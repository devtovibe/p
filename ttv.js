/*
 * ttvrun.js — Торрент-ТВ (ttvrun.one / inwebview.com / streamoteka.com) для Lampa
 * ТВ-каналы + фильмы/сериалы (ленты как в Лампе, фильтры и сортировка в боковой панели). Cookies не хранятся в Lampa. ES5 (Chromium 38).
 *
 * Поиск: вкладка «Торрент-ТВ» в общем поиске Лампы (фильмы, каналы, передачи и записи) и лупа в самом
 * «Торрент-ТВ» (каналы + передачи). Прошедшие передачи без записи в выдачу не попадают.
 * В плеере канала кнопка «Info» на пульте показывает программу канала поверх видео.
 *
 * Все запросы идут через воркер ttvrun-worker.js (адрес зашит ниже в WORKER, ключа нет).
 * Настройки → «Торрент-ТВ»: «Войти в аккаунт» / «Выйти из аккаунта» — плагин отправляет почту
 * и пароль воркеру (POST /login), воркер входит на сайт и держит сессию. В Lampa пароль хранится только до первого успешного входа.
 */
(function () {
    'use strict';

    if (window.ttvrun_plugin_loaded) return;
    window.ttvrun_plugin_loaded = true;

    var VERSION = '1.8.1';
    var WORKER = 'https://ttvrun.kiro41032.workers.dev';
    var API_TV = 'https://inwebview.com';
    var API_MAIN = 'https://ttvrun.one';
    var FAV_KEY = 'ttvrun_favs';
    var API_FILMS = 'https://streamoteka.com';
    var PAGE = 60;

    // ноти включены только для входа/выхода из аккаунта (passFlow/logoutFlow), остальные выключены.
    // NOTIFY = true — вернуть все уведомления
    var NOTIFY = false;
    function noty(t) { if (NOTIFY) { try { Lampa.Noty.show(t); } catch (e) { /* ok */ } } }

    var ICON_TV = '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="13" rx="2"></rect><polyline points="8 2 12 6 16 2"></polyline></svg>';
    var ICON_FILM = '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"></rect><line x1="7" y1="4" x2="7" y2="20"></line><line x1="17" y1="4" x2="17" y2="20"></line><line x1="3" y1="12" x2="21" y2="12"></line></svg>';

    var ICON_SEARCH = '<svg viewBox="0 0 23 22" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="10" cy="9.6" r="8.4" stroke="currentColor" stroke-width="2.4"></circle><path d="M20.8 20.4L18.2 17.9" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"></path></svg>';

    /* ---------------------------------------------------------------- utils */

    function pad(n) { return n < 10 ? '0' + n : '' + n; }

    function qs(o) {
        var a = [], k;
        for (k in o) {
            if (o.hasOwnProperty(k) && o[k] !== undefined && o[k] !== null && o[k] !== '') {
                a.push(encodeURIComponent(k) + '=' + encodeURIComponent(o[k]));
            }
        }
        return a.length ? '?' + a.join('&') : '';
    }

    function trim(s) { return String(s || '').replace(/^\s+|\s+$/g, ''); }

    // небольшой кэш в хранилище Лампы (переживает перезапуск): подборки, жанры, страны
    function pget(key, ttl) {
        var v, o;
        try {
            v = Lampa.Storage.get(key, '');
            o = typeof v === 'string' ? JSON.parse(v) : v;
        } catch (e) { o = null; }
        return (o && o.t && o.d && new Date().getTime() - o.t < ttl) ? o.d : null;
    }

    function pset(key, d) {
        try { Lampa.Storage.set(key, JSON.stringify({ t: new Date().getTime(), d: d })); } catch (e) { /* ok */ }
    }

    function pdel(key) {
        try { Lampa.Storage.set(key, ''); } catch (e) { /* ok */ }
    }

    function withProxy(url) {
        return WORKER + '/?url=' + encodeURIComponent(url);
    }

    function codeFrom(x) {
        var s = '';
        try {
            if (typeof x === 'string') s = x;
            else if (x) s = x.responseText || x.message || JSON.stringify(x) || '';
        } catch (e) { s = ''; }
        var m = /"error"\s*:\s*"([a-z_]+)"/.exec(s);
        if (m) return m[1];
        var known = ['registration_required', 'vip_required', 'rate_limited', 'not_found',
            'state_inspection', 'state_error', 'state_disabled', 'state_blocked', 'state_suspended'];
        for (var i = 0; i < known.length; i++) if (s.indexOf(known[i]) > -1) return known[i];
        return '';
    }

    function errText(e) {
        var c = e && e.code;
        var map = {
            registration_required: 'Сайт просит вход в аккаунт. Войди: Настройки → Торрент-ТВ → Войти в аккаунт (нужен прокси-воркер)',
            no_credentials: 'Вход не выполнен: Настройки → Торрент-ТВ → Войти в аккаунт',
            login_failed: 'Не удалось войти на сайт — проверь почту и пароль (Настройки → Торрент-ТВ → Войти в аккаунт)',
                        forbidden: 'Воркер отклонил запрос: у него ещё задан секрет KEY — удали его в настройках воркера',
            not_allowed: 'Прокси не разрешает этот адрес',
            vip_required: 'Доступно только по VIP-подписке',
            state_inspection: 'Поток проходит проверку',
            state_error: 'Ошибка потока',
            state_disabled: 'Трансляция отключена администрацией',
            state_blocked: 'Трансляция закрыта правообладателем',
            state_suspended: 'Трансляция временно приостановлена',
            rate_limited: 'Слишком много запросов, попробуй позже',
            not_found: 'Не найдено',
            timeout: 'Сайт не отвечает (таймаут)',
            invalid_response: 'Сайт вернул не то, что ожидалось',
            network_error: 'Нет связи с сайтом (сеть или CORS). Укажи прокси в настройках «Торрент-ТВ»'
        };
        return map[c] || ('Ошибка: ' + (c || 'неизвестно'));
    }

    /* -------------------------------------------------------------- network */

    function xhrGet(url, good, bad) {
        var x = new XMLHttpRequest();
        x.open('GET', url, true);
        x.timeout = 12000;
        x.setRequestHeader('Accept', 'application/json');
        x.onload = function () {
            if (x.status >= 200 && x.status < 300) good(x.responseText);
            else bad(codeFrom(x.responseText) || ('http_' + x.status), x.status);
        };
        x.onerror = function () { bad('network_error', 0); };
        x.ontimeout = function () { bad('timeout', 0); };
        x.send();
    }

    function nativeGet(url, good, bad) {
        var net = new Lampa.Reguest();
        net.native(url, function (r) { good(r); }, function (e) {
            bad(codeFrom(e) || 'network_error', e && e.status ? e.status : 0);
        }, false, { dataType: 'text', timeout: 12000 });
    }

    function rawRequest(url, ok, fail) {
        var full = withProxy(url);
        var done = false;

        function good(d) {
            if (done) return;
            done = true;
            if (typeof d === 'string') {
                try { d = JSON.parse(d); } catch (e) { return fail({ code: 'invalid_response' }); }
            }
            if (!d || d.success === false) return fail({ code: (d && d.error) || 'error' });
            ok(d);
        }

        function bad(code, status) {
            if (done) return;
            done = true;
            fail({ code: code, status: status });
        }

        var useNative = false;
        try {
            useNative = Lampa.Platform.is('android') && typeof Lampa.Reguest === 'function' &&
                typeof (new Lampa.Reguest()).native === 'function';
        } catch (e) { useNative = false; }

        if (useNative) {
            try { nativeGet(full, good, bad); return; } catch (e2) { /* fallback to XHR */ }
        }
        xhrGet(full, good, bad);
    }

    // «страховка» от зависших запросов: если ответа нет HEDGE_MS (или пришла ошибка) — шлём второй такой же;
    // кто ответит первым, тот и победил. Зависший запрос больше не держит экран 12–20 секунд
    var HEDGE_MS = 3500;

    function hedged(url, ok, fail) {
        var fin = false, started = 0, running = 0, timer = null;

        function start() {
            started++;
            running++;
            rawRequest(url, function (d) {
                running--;
                if (fin) return;
                fin = true;
                clearTimeout(timer);
                ok(d);
            }, function (e) {
                running--;
                if (fin) return;
                if (started < 2) { clearTimeout(timer); start(); }
                else if (!running) { fin = true; fail(e); }
            });
        }

        start();
        timer = setTimeout(function () { if (!fin && started < 2) start(); }, HEDGE_MS);
    }

    /* ------------------------------------------ очередь, кэш, дедупликация */

    var MAX_PAR = 4;          // одновременных запросов к воркеру: больше — старый ТВ только захлёбывается
    var CACHE = {};
    var CACHE_N = 0;
    var WAIT = {};
    var QUEUE = [];
    var ACTIVE = 0;

    function pump() {
        var job;
        while (ACTIVE < MAX_PAR && QUEUE.length) {
            job = QUEUE.shift();
            ACTIVE++;
            job();
        }
    }

    // opt.ttl — держать ответ в памяти (мс), одинаковые запросы в полёте склеиваются;
    // opt.hi — вне очереди (действия пользователя: открыть фильм, запустить канал, поиск)
    function request(url, ok, fail, opt) {
        var ttl = opt && opt.ttl ? opt.ttl : 0;
        var hit = ttl ? CACHE[url] : null;
        var job;

        if (hit && new Date().getTime() - hit.t < ttl) {
            setTimeout(function () { ok(hit.d); }, 0);
            return;
        }
        if (ttl && WAIT[url]) { WAIT[url].push([ok, fail]); return; }
        if (ttl) WAIT[url] = [[ok, fail]];

        job = function () {
            hedged(url, function (d) {
                var w = (ttl && WAIT[url]) || [[ok, fail]], i;
                ACTIVE--;
                if (ttl) {
                    delete WAIT[url];
                    if (CACHE_N > 80) { CACHE = {}; CACHE_N = 0; }
                    if (!CACHE[url]) CACHE_N++;
                    CACHE[url] = { t: new Date().getTime(), d: d };
                }
                pump();
                for (i = 0; i < w.length; i++) w[i][0](d);
            }, function (e) {
                var w = (ttl && WAIT[url]) || [[ok, fail]], i;
                ACTIVE--;
                if (ttl) delete WAIT[url];
                pump();
                for (i = 0; i < w.length; i++) w[i][1](e);
            });
        };

        if (opt && opt.hi) QUEUE.unshift(job); else QUEUE.push(job);
        pump();
    }

    /* ----------------------------------------------------------------- CSS */

    function addStyle() {
        if ($('#ttvrun-style').length) return;
        $('body').append('<style id="ttvrun-style">' +
            '.ttv-msg{padding:1em 1.5em;font-size:1.3em;opacity:.7}' +
            '.ttv-grid{display:-webkit-flex;display:flex;-webkit-flex-wrap:wrap;flex-wrap:wrap;padding:0 1em 8em 1em}' +
            '.ttv-ch{width:16.66%;padding:0 .5em;margin-bottom:1.2em;box-sizing:border-box}' +
            '.ttv-ch__box{position:relative;height:0;padding-bottom:56.25%;border-radius:.5em;background:#2a2a2e;overflow:hidden}' +
            '.ttv-ch__box.ttv-lightbg{background:#e6e6e6}' +
            '.ttv-ch__img{position:absolute;top:10%;left:10%;width:80%;height:80%;object-fit:contain}' +
            '.ttv-ch__tag{position:absolute;top:.3em;right:.3em;padding:.1em .4em;border-radius:.3em;background:rgba(0,0,0,.65);color:#fff;font-size:.9em}' +
            '.ttv-ch.focus .ttv-ch__box{box-shadow:0 0 0 .25em #fff}' +
            '.ttv-ch__name{margin-top:.5em;font-size:1.2em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
            '.ttv-ch__prog{font-size:.95em;opacity:.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-height:1.2em}' +
            '.ttv-content{display:-webkit-flex;display:flex;padding:0 1.5em;line-height:1.3}' +
            '.ttv-content>div{-webkit-flex-shrink:0;flex-shrink:0}' +
            '.ttv-content__menu{width:28%;padding-right:3em;box-sizing:border-box}' +
            '.ttv-content__list{width:27%}' +
            '.ttv-content__det{width:45%;padding-left:3em;box-sizing:border-box}' +
            '.ttv-menu__head{display:-webkit-flex;display:flex;-webkit-align-items:flex-start;align-items:flex-start;margin-bottom:2em}' +
            '.ttv-menu__title{font-size:2.4em;font-weight:300;margin-right:auto;padding-right:1em}' +
            '.ttv-menu__search{padding:.5em;margin-top:.6em;-webkit-flex-shrink:0;flex-shrink:0}' +
            '.ttv-menu__search>svg{width:1.5em;height:1.5em}' +
            '.ttv-menu__search.focus{border-radius:100%;background:#fff;color:#000}' +
            '.ttv-menu__item{font-size:1.4em;font-weight:300;padding:.5em .8em;opacity:.6;border-radius:.8em;margin-bottom:.3em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
            '.ttv-menu__item.active{background:rgba(255,255,255,.1);opacity:1}' +
            '.ttv-menu__item.focus{background:#fff;color:#000;opacity:1}' +
            '.ttv-list{padding:1em;padding-left:5em}' +
            '.ttv-chan{position:relative;background:#464646;border-radius:1em;padding-bottom:62%;margin-bottom:1em}' +
            '.ttv-chan.ttv-light{background:#e6e6e6;color:#000}' +
            '.ttv-chan__body{position:absolute;top:0;left:0;right:0;bottom:0;display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;-webkit-justify-content:center;justify-content:center;-webkit-flex-direction:column;flex-direction:column;padding:1em;text-align:center}' +
            '.ttv-chan__img{max-width:80%;max-height:80%;object-fit:contain;opacity:0}' +
            '.ttv-chan.loaded .ttv-chan__img{opacity:1}' +
            '.ttv-chan__fb{font-size:1.3em;font-weight:600;overflow:hidden;max-height:3.2em}' +
            '.ttv-chan__num{position:absolute;top:50%;right:100%;margin-right:.5em;margin-top:-.7em;font-size:1.9em;font-weight:600;color:#fff;opacity:.5}' +
            '.ttv-chan__tag{position:absolute;top:.5em;right:.6em;font-size:.9em;opacity:.8}' +
            '.ttv-chan.active::before,.ttv-chan.focus::before{content:"";position:absolute;top:-.5em;left:-.5em;right:-.5em;bottom:-.5em;border:.3em solid #fff;border-radius:1.4em;opacity:.4}' +
            '.ttv-chan.focus::before{opacity:1}' +
            '.ttv-det{padding-top:3.5em}' +
            '.ttv-det__play{font-size:1.3em;margin-bottom:.5em;min-height:1.3em}' +
            '.ttv-det__play .lb{background:rgba(255,255,255,.3);border-radius:.2em;padding:0 .4em}' +
            '.ttv-det__title{font-size:3.3em;font-weight:700}' +
            '.ttv-det__prog{padding-top:2.5em}' +
            '.ttv-prog{display:-webkit-flex;display:flex;font-size:1.3em;font-weight:300}' +
            '.ttv-prog__time{width:7.5em;-webkit-flex-shrink:0;flex-shrink:0;opacity:.7}' +
            '.ttv-prog__body{-webkit-flex-grow:1;flex-grow:1}' +
            '.ttv-prog__bar{border-radius:1em;background:rgba(255,255,255,.1);margin-top:.9em}' +
            '.ttv-prog__bar>div{height:.2em;min-height:2px;border-radius:1em;background:#fff}' +
            '.ttv-chan__prog{display:none;position:absolute;left:.6em;right:.6em;bottom:.45em;font-size:.85em;opacity:.7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center}' +
            '.ttv-det__play .lb{letter-spacing:.05em;font-size:.85em;color:#fff;background:#e8453c}' +
            '.ttv-now__title{font-size:1.9em;font-weight:600;line-height:1.2}' +
            '.ttv-now__next{font-size:1.2em;opacity:.55;margin-top:.5em}' +
            '.ttv-now__row{display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;margin-top:1em;font-size:1.1em}' +
            '.ttv-now__row .ttv-prog__bar{-webkit-flex-grow:1;flex-grow:1;margin:0 1em 0 0;height:.35em;border-radius:1em;background:rgba(255,255,255,.12);overflow:hidden}' +
            '.ttv-now__row .ttv-prog__bar>div{height:100%;min-height:0;border-radius:1em;background:#e8453c}' +
            '.ttv-now__left{-webkit-flex-shrink:0;flex-shrink:0;opacity:.6;white-space:nowrap}' +
            '.ttv-sched{margin-top:2em}' +
            '.ttv-sched__row{display:-webkit-flex;display:flex;font-size:1.2em;font-weight:300;margin-bottom:.8em}' +
            '.ttv-sched__time{width:4em;-webkit-flex-shrink:0;flex-shrink:0;opacity:.55}' +
            '.ttv-sched__name{-webkit-flex-grow:1;flex-grow:1}' +
            '.ttv-mobile.ttv-content{display:block;padding:0 1em}' +
            '.ttv-mobile .ttv-content__menu,.ttv-mobile .ttv-content__list,.ttv-mobile .ttv-content__det{width:100%;padding:0}' +
            '.ttv-mobile .ttv-menu{display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;padding:.3em 0}' +
            '.ttv-mobile .ttv-menu__head{margin:0 .5em 0 0}' +
            '.ttv-mobile .ttv-menu__title{display:none}' +
            '.ttv-mobile .ttv-menu__search{margin-top:0}' +
            '.ttv-mobile .ttv-menu__list{display:-webkit-flex;display:flex}' +
            '.ttv-mobile .ttv-menu__item{-webkit-flex-shrink:0;flex-shrink:0;margin:0 .4em 0 0;font-size:1.25em}' +
            '.ttv-mobile .ttv-list{display:-webkit-flex;display:flex;padding:.7em .5em 1em .5em}' +
            '.ttv-mobile .ttv-chan{padding-bottom:0;width:12em;height:8.5em;margin:0 1.1em 0 0;-webkit-flex-shrink:0;flex-shrink:0}' +
            '.ttv-mobile .ttv-chan__num{display:none}' +
            '.ttv-mobile .ttv-chan__body{padding:.5em .5em 1.8em}' +
            '.ttv-mobile .ttv-chan__img{max-height:60%}' +
            '.ttv-mobile .ttv-chan__prog{display:block}' +
            '.ttv-mobile .ttv-det{padding-top:.3em;overflow:hidden}' +
            '.ttv-mobile .ttv-det__title{font-size:2.2em}' +
            '.ttv-mobile .ttv-now__title{font-size:1.5em}' +
            '.ttv-mobile .ttv-sched{margin-top:1.2em}' +
            '.ttv-mobile .ttv-sched__row{font-size:1.1em;margin-bottom:.5em}' +
            '.ttv-chan__fav{display:none;position:absolute;top:.4em;left:.6em;font-size:1.1em;color:#ffd54a;text-shadow:0 0 .3em rgba(0,0,0,.6)}' +
            '.ttv-chan.isfav .ttv-chan__fav{display:block}' +
            '.ttv-epg__head{display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;padding:1em 1.5em 1em}' +
            '.ttv-epg__logo{width:9em;height:5.6em;border-radius:.6em;background:#464646;display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;-webkit-justify-content:center;justify-content:center;margin-right:1.2em;-webkit-flex-shrink:0;flex-shrink:0;overflow:hidden}' +
            '.ttv-epg__logo.ttv-lightbg{background:#e6e6e6}' +
            '.ttv-epg__logo img{max-width:80%;max-height:80%;object-fit:contain}' +
            '.ttv-epg__name{font-size:2.2em;font-weight:700;line-height:1.2}' +
            '.ttv-epg__sub{font-size:1.2em;opacity:.55;margin-top:.3em}' +
            '.ttv-epg__list{padding:0 1.5em 8em}' +
            '.ttv-epg__date{font-size:1.2em;opacity:.5;margin:1.3em 0 .7em 5.6em}' +
            '.ttv-epg__row{display:-webkit-flex;display:flex;padding:.6em .8em;border-radius:.5em;font-size:1.3em;font-weight:300;margin-bottom:.3em}' +
            '.ttv-epg__row.past{opacity:.45}' +
            '.ttv-epg__row.focus{background:#fff;color:#000;opacity:1}' +
            '.ttv-epg__time{width:4.5em;-webkit-flex-shrink:0;flex-shrink:0;opacity:.7}' +
            '.ttv-epg__body{-webkit-flex-grow:1;flex-grow:1}' +
            '.ttv-epg__row .lb{font-size:.7em;letter-spacing:.05em;color:#fff;background:#e8453c;border-radius:.2em;padding:.1em .4em;margin-right:.7em;vertical-align:middle}' +
            '.ttv-epg__bar{border-radius:1em;background:rgba(255,255,255,.15);margin-top:.6em;overflow:hidden}' +
            '.ttv-epg__row.focus .ttv-epg__bar{background:rgba(0,0,0,.15)}' +
            '.ttv-epg__bar>div{height:.25em;min-height:3px;background:#e8453c}' +
            '.ttv-mobile .ttv-chan__fav{top:.3em;left:.4em}' +
            '.ttv-sep{font-size:1.3em;font-weight:300;opacity:.6;padding:.3em 0 .9em .2em;margin-top:.6em}' +
            '.ttv-pcard{padding-bottom:75%}' +
            '.ttv-pcard .ttv-chan__body{-webkit-align-items:flex-start;align-items:flex-start;text-align:left;padding:.6em .9em;overflow:hidden}' +
            '.ttv-pcard__t{font-size:1.8em;font-weight:700;line-height:1.1}' +
            '.ttv-pcard__d{font-size:.95em;opacity:.6;margin-top:.1em}' +
            '.ttv-pcard__n{font-size:1.1em;margin-top:.5em;max-height:2.6em;line-height:1.3;overflow:hidden}' +
            '.ttv-pcard__c{font-size:.9em;opacity:.6;margin-top:.3em;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
            '.ttv-pcard .ttv-chan__tag{font-size:.8em;font-weight:700;letter-spacing:.04em}' +
            '.ttv-pcard.ttv-st-live .ttv-chan__tag{color:#ff6b61;opacity:1}' +
            '.ttv-pcard.ttv-st-rec .ttv-chan__tag{color:#6fd08c;opacity:1}' +
            '.ttv-pcard.ttv-st-past{opacity:.55}' +
            '.ttv-pcard.ttv-st-past.focus,.ttv-pcard.ttv-st-past.active{opacity:1}' +
            '.ttv-mobile .ttv-sep{-webkit-flex-shrink:0;flex-shrink:0;-webkit-align-self:center;align-self:center;margin:0 1.2em 0 .2em;padding:0 0 0 .6em;border-left:.2em solid #e8453c;max-width:7em;font-size:1.1em;opacity:.8}' +
            '.ttv-mobile .ttv-pcard .ttv-chan__body{padding:.5em .7em}' +
            '.ttv-mobile .ttv-pcard__t{font-size:1.5em}' +
            '.ttv-mobile .ttv-pcard__n{font-size:1em}' +
            '.ttv-fav{position:absolute;top:.5em;right:.5em;z-index:3;width:2.2em;height:2.2em;border-radius:.6em;background:#e8453c;color:#fff;display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;-webkit-justify-content:center;justify-content:center;box-shadow:0 .1em .4em rgba(0,0,0,.5);pointer-events:none}' +
            '.ttv-fav svg{width:60%;height:60%;display:block}' +
            'img.card__img[src*="ttvrun.one/uploads/"]{object-fit:contain;background:#20242c;padding:10%;box-sizing:border-box}' +
            'img.card__img[src*="ttvrun.one/uploads/"][src$="#dk"]{background:#e8eaee}' +
            '</style>');
    }

    /* ----------------------------------------------------------- shared UI */

    function makeController(scroll, getLast, onBack) {
        return {
            toggle: function () {
                Lampa.Controller.collectionSet(scroll.render());
                Lampa.Controller.collectionFocus(getLast() || false, scroll.render());
            },
            left: function () {
                if (Navigator.canmove('left')) Navigator.move('left');
                else Lampa.Controller.toggle('menu');
            },
            right: function () { Navigator.move('right'); },
            up: function () {
                if (Navigator.canmove('up')) Navigator.move('up');
                else Lampa.Controller.toggle('head');
            },
            down: function () {
                if (Navigator.canmove('down')) Navigator.move('down');
            },
            back: onBack
        };
    }

    function selectList(title, items, onSelect, onClose) {
        var back = 'content';
        try { back = Lampa.Controller.enabled().name; } catch (e) { back = 'content'; }
        Lampa.Select.show({
            title: title,
            items: items,
            onSelect: function (a) { onSelect(a); },
            onBack: function () {
                Lampa.Controller.toggle(back);
                if (onClose) onClose();
            }
        });
    }

    /* ----------------------------------------------------------------- EPG */

    var EPG = { t: 0, d: null };
    var TIME = { off: 0, tz: 10800, t: 0 };
    var SCHED = {};
    var STREAM = {};

    function esc(s) {
        return String(s === undefined || s === null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    // серверное время (часы ТВ часто врут) и часовой пояс программы
    function nowSec() { return Math.floor((new Date().getTime() + TIME.off) / 1000); }

    function syncTime(cb) {
        var n = new Date().getTime();
        if (TIME.t && n - TIME.t < 600000) return cb();
        request(API_TV + '/api/time', function (j) {
            if (j.now) TIME.off = j.now * 1000 - new Date().getTime();
            if (typeof j.timezone_seconds === 'number') TIME.tz = j.timezone_seconds;
            TIME.t = new Date().getTime();
            cb();
        }, function () { cb(); });
    }

    function fmtHM(ts) {
        var d = new Date((ts + TIME.tz) * 1000);
        return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
    }

    function fmtLeft(sec) {
        var m = Math.ceil(sec / 60);
        if (m < 1) m = 1;
        if (m >= 60) return Math.floor(m / 60) + ' ч ' + pad(m % 60) + ' мин';
        return m + ' мин';
    }

    // «сейчас» по всем каналам одним запросом (для карточек)
    function loadEpg(cb) {
        var now = new Date().getTime();
        if (EPG.d && now - EPG.t < 60000) return cb(EPG.d);
        request(API_TV + '/api/epg/now', function (j) {
            EPG.d = j.now || {};
            EPG.t = now;
            cb(EPG.d);
        }, function () { /* без программы тоже работает */ });
    }

    // расписание одного канала: [{start, stop, title}] (секунды)
    function loadSched(epgId, cb) {
        var n = new Date().getTime();
        var s = SCHED[epgId];
        if (s && s.list && n - s.t < 300000) return cb(s.list);
        if (s && s.wait) { s.wait.push(cb); return; }
        s = SCHED[epgId] = { t: 0, list: null, wait: [cb] };

        function finish(list) {
            var w = s.wait, i;
            s.list = list;
            // пустой ответ перепроверим через минуту
            s.t = new Date().getTime() - (list.length ? 0 : 240000);
            s.wait = null;
            for (i = 0; i < w.length; i++) w[i](list);
        }

        syncTime(function () {
            var now = nowSec();
            request(API_TV + '/api/epg' + qs({ epg_id: epgId, btime: now - 7200, etime: now + 50400 }), function (j) {
                var arr = j.programs || [], list = [], i;
                for (i = 0; i < arr.length; i++) list.push({ start: arr[i].btime, stop: arr[i].etime, title: ptitle(arr[i].name) });
                list.sort(function (a, b) { return a.start - b.start; });
                finish(list);
            }, function () { finish([]); });
        });
    }

    function idxAt(list, ts) {
        var i;
        for (i = 0; i < list.length; i++) if (ts >= list[i].start && ts < list[i].stop) return i;
        return -1;
    }

    // название передачи: «┊» (разделитель серий) на ТВ часто рисуется квадратиком
    function ptitle(s) { return String(s || '').replace(/\s*\u250a\s*/g, ' \u00b7 '); }

    function dayStartSec(ts) { return Math.floor((ts + TIME.tz) / 86400) * 86400 - TIME.tz; }

    var WD = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
    var MN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

    function dayLabel(ts) {
        var diff = Math.floor((ts + TIME.tz) / 86400) - Math.floor((nowSec() + TIME.tz) / 86400);
        var d = new Date((ts + TIME.tz) * 1000);
        var date = d.getUTCDate() + ' ' + MN[d.getUTCMonth()];
        if (diff === -1) return 'Вчера \u00b7 ' + date;
        if (diff === 0) return 'Сегодня \u00b7 ' + date;
        if (diff === 1) return 'Завтра \u00b7 ' + date;
        return WD[d.getUTCDay()] + ' \u00b7 ' + date;
    }

    /* ------------------------------------------------- избранное (локально) */

    var FAVC = null;

    function favList() {
        var a;
        if (FAVC) return FAVC;
        a = Lampa.Storage.get(FAV_KEY, '[]');
        if (typeof a === 'string') { try { a = JSON.parse(a); } catch (e) { a = []; } }
        FAVC = (a && typeof a.push === 'function') ? a : [];
        return FAVC;
    }

    function isFav(id) {
        var a = favList(), i;
        for (i = 0; i < a.length; i++) if (a[i].id === id) return true;
        return false;
    }

    function favSnap(ch) {
        return {
            id: ch.id, name: ch.name, logo: ch.logo, logo_tone: ch.logo_tone, hd: ch.hd,
            epg_id: ch.epg_id, access: ch.access, category_id: ch.category_id, adult: ch.adult
        };
    }

    // true — добавили, false — убрали
    function toggleFav(ch) {
        var a = favList().slice(), i, at = -1;
        for (i = 0; i < a.length; i++) if (a[i].id === ch.id) { at = i; break; }
        if (at >= 0) a.splice(at, 1); else a.push(favSnap(ch));
        FAVC = a;
        Lampa.Storage.set(FAV_KEY, a);
        return at < 0;
    }

    /* ------------------------------------- инфо о канале (автор, epg_id) */

    var INFO = {};
    var AUTH = {};
    var GUIDE = {};

    function loadInfo(id, cb) {
        var s = INFO[id];
        if (s && s.d) return cb(s.d);
        if (s && s.wait) { s.wait.push(cb); return; }
        s = INFO[id] = { d: null, wait: [cb] };
        request(API_TV + '/api/channels/' + id, function (j) {
            var w = s.wait, i;
            s.d = j;
            s.wait = null;
            for (i = 0; i < w.length; i++) w[i](j);
        }, function () {
            var w = s.wait, i;
            delete INFO[id];
            for (i = 0; i < w.length; i++) w[i](null);
        });
    }

    function fillInfo(ch, j) {
        var c = j && j.channel;
        if (!c) return;
        if (ch.epg_id === undefined || ch.epg_id === null) ch.epg_id = c.epg_id || 0;
        if (ch.hd === undefined) ch.hd = c.hd;
        if (!ch.logo_tone) ch.logo_tone = c.logo_tone;
        if (!ch.access) ch.access = c.access;
        if (ch.category_id === undefined) ch.category_id = c.category_id;
    }

    // у каналов из списка автора нет epg_id — подтягиваем из карточки канала
    function ensureEpg(ch, cb) {
        if (ch.epg_id !== undefined && ch.epg_id !== null) return cb();
        loadInfo(ch.id, function (j) {
            fillInfo(ch, j);
            if (ch.epg_id === undefined || ch.epg_id === null) ch.epg_id = 0;
            cb();
        });
    }

    // каналы автора: постоянные, временные и на модерации
    function loadAuthor(id, ok, fail) {
        var c = AUTH[id];
        if (c && new Date().getTime() - c.t < 300000) return ok(c.list);

        function parse(j) {
            var keys = ['permanent', 'temporary', 'moderation'], out = [], k, i, arr;
            for (k = 0; k < keys.length; k++) {
                arr = j[keys[k]] || [];
                for (i = 0; i < arr.length; i++) {
                    out.push({ id: arr[i].id, name: arr[i].name, logo: arr[i].logo, moder: keys[k] === 'moderation' });
                }
            }
            out.sort(function (a, b) { return String(a.name).toLowerCase() < String(b.name).toLowerCase() ? -1 : 1; });
            AUTH[id] = { t: new Date().getTime(), list: out };
            ok(out);
        }

        request(API_TV + '/api/user/' + id, parse, function () {
            request(API_MAIN + '/api/user/' + id, parse, fail);
        });
    }

    // телепрограмма канала на 4 дня (вчера … послезавтра), по дням — как на сайте
    function loadGuide(epgId, cb) {
        var g = GUIDE[epgId];
        if (g && g.list && new Date().getTime() - g.t < 300000) return cb(g.list);
        syncTime(function () {
            var base = dayStartSec(nowSec()), days = [-1, 0, 1, 2], left = days.length, all = [];

            function done() {
                var seen = {}, out = [], i, key;
                all.sort(function (a, b) { return a.start - b.start; });
                for (i = 0; i < all.length; i++) {
                    key = all[i].start + '|' + all[i].stop;
                    if (seen[key]) continue;
                    seen[key] = 1;
                    out.push(all[i]);
                }
                GUIDE[epgId] = { t: new Date().getTime() - (out.length ? 0 : 240000), list: out };
                cb(out);
            }

            days.forEach(function (d) {
                request(API_TV + '/api/epg' + qs({ epg_id: epgId, btime: base + d * 86400, etime: base + (d + 1) * 86400 }), function (j) {
                    var arr = j.programs || [], k;
                    for (k = 0; k < arr.length; k++) all.push({ start: arr[k].btime, stop: arr[k].etime, title: ptitle(arr[k].name) });
                    if (!--left) done();
                }, function () { if (!--left) done(); });
            });
        });
    }

    /* ------------------------------------------------------- ТВ: компонент */

    var catsCache = null;

    function getCats(cb) {
        if (catsCache) return cb(catsCache);
        request(API_TV + '/api/categories', function (j) {
            catsCache = j.categories || [];
            cb(catsCache);
        }, function (e) { noty(errText(e)); });
    }

    function groupName(ch) {
        var i;
        if (catsCache) for (i = 0; i < catsCache.length; i++) if (catsCache[i].id === ch.category_id) return catsCache[i].name;
        return '';
    }

    /* ---------------------------------------------------------------- плеер */

    function streamFresh(ch) {
        var s = STREAM[ch.id];
        return s && new Date().getTime() - s.t < 240000 ? s.url : '';
    }

    function getStream(ch, ok, fail) {
        var u = streamFresh(ch);
        if (u) return ok(u);
        request(API_TV + '/api/channels/' + ch.id + '/stream', function (j) {
            if (!j.source) return fail({ code: 'state_error' });
            STREAM[ch.id] = { t: new Date().getTime(), url: j.source };
            ok(j.source);
        }, fail, { hi: true });
    }

    // плеер просит адрес канала синхронно, поэтому если в кэше нет — ждём ответ (обычно канал уже подгружен заранее)
    var SYNC_ERR = '';

    function streamSync(ch) {
        var u = streamFresh(ch), x, j;
        if (u) return u;
        SYNC_ERR = '';
        try {
            x = new XMLHttpRequest();
            x.open('GET', withProxy(API_TV + '/api/channels/' + ch.id + '/stream'), false);
            x.send();
            if (x.status >= 200 && x.status < 300) {
                j = JSON.parse(x.responseText);
                if (j && j.source) {
                    STREAM[ch.id] = { t: new Date().getTime(), url: j.source };
                    return j.source;
                }
            } else SYNC_ERR = codeFrom(x.responseText);
        } catch (e) { SYNC_ERR = 'network_error'; }
        return '';
    }

    function prefetch(list, pos) {
        setTimeout(function () {
            var a = list[pos + 1], b = list[pos - 1];
            if (a && !streamFresh(a)) getStream(a, function () { }, function () { });
            if (b && !streamFresh(b)) getStream(b, function () { }, function () { });
        }, 600);
    }

    function openPlayer(list, idx, url) {
        var update = null;
        var data = { url: url, title: list[idx].name, position: idx, total: list.length, tv: true };

        if (typeof Lampa.Player.iptv !== 'function') {
            // старая Лампа без IPTV-плеера: играем один канал
            return Lampa.Player.play({ url: url, title: list[idx].name, tv: true });
        }

        PL.on = true;
        PL.ch = list[idx];
        infoInit();

        data.onGetChannel = function (position) {
            var c = list[position] || list[0];
            PL.ch = c;
            var channel = {
                id: c.id, name: c.name, group: groupName(c), icons: [], original: c,
                epg_id: c.epg_id, logo: c.logo,
                url: position === idx && data.url ? data.url : streamSync(c)
            };
            if (!channel.url) noty(errText({ code: SYNC_ERR || 'state_error' }));
            data.url = '';
            prefetch(list, position);

            ensureEpg(c, function () {
                channel.epg_id = c.epg_id;
                if (c.epg_id) {
                    loadSched(c.epg_id, function (lst) {
                        var p = idxAt(lst, nowSec());
                        Lampa.Player.programReady({ channel: channel, position: p < 0 ? 0 : p, total: lst.length });
                    });
                } else {
                    Lampa.Player.programReady({ channel: channel, position: 0, total: 0 });
                }
            });
            return channel;
        };

        data.onGetProgram = function (channel, position, container) {
            var s = channel.epg_id && SCHED[channel.epg_id];
            var lst = (s && s.list) || [];
            var noprog = document.createElement('div');
            var cur, part;

            update = null;
            noprog.addClass('player-panel-iptv-item__prog-load');
            noprog.text('Нет программы передач');
            container[0].empty().append(noprog);
            if (!lst.length) return;

            cur = idxAt(lst, nowSec());
            part = lst.slice(position, position + 2);
            if (part.length) container[0].empty();

            part.forEach(function (prog, k) {
                var item = document.createElement('div');
                var span = document.createElement('span');
                var isNow = (position + k) === cur;
                var tl, div;

                item.addClass('player-panel-iptv-item__prog-item');
                span.html(fmtHM(prog.start) + (isNow ? ' - ' + fmtHM(prog.stop) : '') + ' &nbsp; ' + esc(prog.title));
                item.append(span);

                if (isNow) {
                    item.addClass('watch');
                    tl = document.createElement('div');
                    tl.addClass('player-panel-iptv-item__prog-timeline');
                    div = document.createElement('div');
                    div.style.width = pctOf(prog) + '%';
                    tl.append(div);
                    item.append(tl);
                    update = function () {
                        var p = pctOf(prog), n;
                        div.style.width = p + '%';
                        if (p >= 100) {
                            n = idxAt(lst, nowSec());
                            if (n !== cur) Lampa.Player.programReady({ channel: channel, position: n < 0 ? lst.length - 1 : n, total: lst.length });
                        }
                    };
                }
                container[0].append(item);
            });
        };

        Lampa.Player.iptv(data);

        var tm = setInterval(function () { if (update) update(); }, 10000);
        var destroy = function () {
            try { Lampa.Player.listener.remove('destroy', destroy); } catch (e) { /* ok */ }
            clearInterval(tm);
            update = null;
            PL.on = false;
            PL.ch = null;
            infoClose();
        };
        try { Lampa.Player.listener.follow('destroy', destroy); } catch (e2) { /* ok */ }
    }

    function pctOf(prog) {
        var p = (nowSec() - prog.start) / (prog.stop - prog.start) * 100;
        return Math.round(Math.min(100, Math.max(0, p)));
    }

    /* ------------------------------------------- программа канала поверх плеера */

    // Кнопка «Info» на пульте в плеере канала. Оверлей создаётся только по нажатию и целиком удаляется
    // при закрытии: ни таймеров, ни анимаций, ни картинок, ни размытия — один статичный слой с текстом.
    // Один слушатель клавиш на весь плагин, вне плеера он сразу выходит.
    var PL = { on: false, ch: null };
    var INFO = { el: null, list: null, rows: [], sel: 0, seq: 0 };

    function infoStyle() {
        if (document.getElementById('ttvrun-info-style')) return;
        var st = document.createElement('style');
        st.id = 'ttvrun-info-style';
        st.appendChild(document.createTextNode(
            '.ttv-info{position:fixed;top:0;left:0;right:0;bottom:0;z-index:100000;background:rgba(0,0,0,.8);color:#fff;' +
            'font-size:1.15vw;line-height:1.3;display:-webkit-flex;display:flex;-webkit-align-items:center;align-items:center;' +
            '-webkit-justify-content:center;justify-content:center}' +
            '.ttv-info__card{width:52em;max-width:94%;max-height:82%;box-sizing:border-box;padding:1.5em 1.7em 1.1em;border-radius:1em;' +
            'background:#16181e;display:-webkit-flex;display:flex;-webkit-flex-direction:column;flex-direction:column}' +
            '.ttv-info__head{-webkit-flex-shrink:0;flex-shrink:0;padding-bottom:.9em;border-bottom:1px solid rgba(255,255,255,.12)}' +
            '.ttv-info__ch{font-size:1.7em;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
            '.ttv-info__sub{margin-top:.15em;font-size:.8em;letter-spacing:.12em;color:rgba(255,255,255,.5)}' +
            '.ttv-info__list{position:relative;margin-top:.7em;overflow:hidden;-webkit-flex:1 1 auto;flex:1 1 auto;min-height:12em}' +
            '.ttv-info__day{padding:.7em 0 .3em .9em;font-size:.8em;letter-spacing:.08em;text-transform:uppercase;color:rgba(255,255,255,.45)}' +
            '.ttv-info__row{display:-webkit-flex;display:flex;padding:.55em .8em .55em .65em;border-left:.25em solid transparent;border-radius:.3em}' +
            '.ttv-info__row--past{opacity:.45}' +
            '.ttv-info__row--sel{background:#2a2d37;border-left-color:#e8453c}' +
            '.ttv-info__time{width:4.4em;-webkit-flex-shrink:0;flex-shrink:0;color:rgba(255,255,255,.65);font-size:1.05em}' +
            '.ttv-info__body{-webkit-flex:1 1 auto;flex:1 1 auto;min-width:0}' +
            '.ttv-info__name{font-size:1.2em}' +
            '.ttv-info__row--now .ttv-info__name{font-size:1.45em;font-weight:600}' +
            '.ttv-info__meta{margin-top:.25em;font-size:.85em;color:rgba(255,255,255,.65)}' +
            '.ttv-info__live{color:#ff6a5f;font-weight:600}' +
            '.ttv-info__bar{margin-top:.5em;height:.3em;border-radius:.15em;background:rgba(255,255,255,.18);overflow:hidden}' +
            '.ttv-info__bar i{display:block;height:100%;background:#e8453c}' +
            '.ttv-info__hint{-webkit-flex-shrink:0;flex-shrink:0;margin-top:.8em;padding-top:.8em;border-top:1px solid rgba(255,255,255,.12);' +
            'font-size:.8em;color:rgba(255,255,255,.5);text-align:center}' +
            '@media (max-width:767px){.ttv-info{font-size:2.6vw}}'
        ));
        document.body.appendChild(st);
    }

    function infoRowTop(r) {
        var pv = r.previousSibling;
        return pv && pv.className && pv.className.indexOf('ttv-info__day') >= 0 ? pv.offsetTop : r.offsetTop;
    }

    function infoSelect(n, jump) {
        var rows = INFO.rows, L = INFO.list, r, top, bot;
        if (!rows.length) return;
        if (n < 0) n = 0;
        if (n > rows.length - 1) n = rows.length - 1;
        if (rows[INFO.sel]) rows[INFO.sel].className = rows[INFO.sel].className.replace(' ttv-info__row--sel', '');
        INFO.sel = n;
        r = rows[n];
        r.className += ' ttv-info__row--sel';
        if (jump) {      // при открытии: выбранная передача почти сверху, над ней виден хвост предыдущей
            L.scrollTop = infoRowTop(rows[n > 0 ? n - 1 : 0]);
            return;
        }
        top = infoRowTop(r);
        bot = r.offsetTop + r.offsetHeight;
        if (top < L.scrollTop) L.scrollTop = top;
        else if (bot > L.scrollTop + L.clientHeight) L.scrollTop = bot - L.clientHeight;
    }

    function infoBuild(ch, lst) {
        var now = nowSec(), cur = idxAt(lst, now), i, p, day = -1, d, cls, h = '', sel = cur, el, left;
        if (sel < 0) {          // между передачами: выбираем ближайшую следующую (или последнюю)
            sel = lst.length - 1;
            for (i = 0; i < lst.length; i++) if (lst[i].start > now) { sel = i; break; }
        }
        for (i = 0; i < lst.length; i++) {
            p = lst[i];
            d = dayStartSec(p.start);
            if (d !== day) { day = d; h += '<div class="ttv-info__day">' + esc(dayLabel(p.start)) + '</div>'; }
            cls = 'ttv-info__row' + (p.stop <= now ? ' ttv-info__row--past' : '') + (i === cur ? ' ttv-info__row--now' : '');
            h += '<div class="' + cls + '"><div class="ttv-info__time">' + fmtHM(p.start) + '</div><div class="ttv-info__body">' +
                '<div class="ttv-info__name">' + esc(p.title) + '</div>';
            if (i === cur) {
                left = p.stop - now;
                h += '<div class="ttv-info__meta"><span class="ttv-info__live">В ЭФИРЕ</span> \u00b7 до ' + fmtHM(p.stop) +
                    ' \u00b7 осталось ' + fmtLeft(left) + '</div><div class="ttv-info__bar"><i style="width:' + pctOf(p) + '%"></i></div>';
            }
            h += '</div></div>';
        }
        infoStyle();
        el = document.createElement('div');
        el.className = 'ttv-info';
        el.innerHTML = '<div class="ttv-info__card"><div class="ttv-info__head"><div class="ttv-info__ch">' + esc(ch.name) +
            '</div><div class="ttv-info__sub">ТЕЛЕПРОГРАММА</div></div><div class="ttv-info__list">' + h +
            '</div><div class="ttv-info__hint">Вверх / вниз \u2014 листать \u00b7 OK или Назад \u2014 закрыть</div></div>';
        el.onclick = infoClose;
        document.body.appendChild(el);
        INFO.el = el;
        INFO.list = el.querySelector('.ttv-info__list');
        INFO.rows = el.querySelectorAll('.ttv-info__row');
        INFO.sel = 0;
        infoSelect(sel, true);
    }

    function infoClose() {
        var el = INFO.el;
        INFO.seq++;
        INFO.el = null;
        INFO.list = null;
        INFO.rows = [];
        if (el && el.parentNode) el.parentNode.removeChild(el);
    }

    function infoOpen() {
        var c = PL.ch, my;
        if (!c || INFO.el) return;
        my = ++INFO.seq;
        ensureEpg(c, function () {
            if (my !== INFO.seq) return;
            if (!c.epg_id) return infoNone();
            syncTime(function () {
                loadSched(c.epg_id, function (lst) {
                    if (my !== INFO.seq || !PL.on || PL.ch !== c) return;
                    if (!lst.length) return infoNone();
                    infoBuild(c, lst);
                });
            });
        });
    }

    function infoNone() {
        try { Lampa.Noty.show('Для этого канала нет программы передач'); } catch (e) { /* ok */ }
    }

    function infoIsKey(e, k) {
        return k === 457 || k === 165 || k === 73 || e.key === 'Info';
    }

    function infoInit() {
        if (window.ttvrun_info_key) return;
        window.ttvrun_info_key = true;
        window.addEventListener('keydown', function (e) {
            var k = e.keyCode || e.which, eat = false;
            if (!PL.on) return;
            if (INFO.el) {
                if (k === 38) { infoSelect(INFO.sel - 1, false); eat = true; }
                else if (k === 40) { infoSelect(INFO.sel + 1, false); eat = true; }
                else if (k === 37 || k === 39) eat = true;
                else if (k === 13 || k === 27 || k === 8 || k === 4 || k === 461 || k === 10009 || infoIsKey(e, k)) { infoClose(); eat = true; }
            } else if (infoIsKey(e, k) && !e.repeat) {
                infoOpen();
                eat = true;
            }
            if (!eat) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        }, true);
    }

    // list — каналы, которые сейчас на экране (в плеере ими можно листать), idx — с какого начать
    function playChannels(list, idx) {
        var ch = list[idx];
        if (!ch) return;
        noty('Загрузка потока…');
        syncTime(function () { });
        getStream(ch, function (url) { openPlayer(list, idx, url); }, function (e) { noty(errText(e)); });
    }

    function ChannelsComponent(object) {
        var self = this;
        var mobile = window.innerWidth <= 767;
        var html = $('<div class="ttv-content' + (mobile ? ' ttv-mobile' : '') + '">' +
            '<div class="ttv-content__menu"></div>' +
            '<div class="ttv-content__list"></div>' +
            '<div class="ttv-content__det"></div></div>');
        var menuScroll = new Lampa.Scroll({ mask: !mobile, over: true, step: mobile ? 250 : 200, horizontal: mobile });
        var listScroll = new Lampa.Scroll({ mask: !mobile, over: true, step: 250, end_ratio: 2, horizontal: mobile });
        var menuBody = $('<div class="ttv-menu"></div>');
        var menuHead = $('<div class="ttv-menu__head"><div class="ttv-menu__title">Торрент-ТВ</div></div>');
        var searchBtn = $('<div class="ttv-menu__search selector">' + ICON_SEARCH + '</div>');
        var menuList = $('<div class="ttv-menu__list"></div>');
        var listBody = $('<div class="ttv-list"></div>');
        var det = $('<div class="ttv-det"><div class="ttv-det__play"></div>' +
            '<div class="ttv-det__title"></div><div class="ttv-det__prog"></div></div>');
        var cat = (object.cat === undefined || object.cat === null) ? '' : String(object.cat);
        var q = object.q || '';
        var author = object.author ? String(object.author) : '';
        var authorName = object.authorName || '';
        var offset = 0;
        var total = 0;
        var loading = false;
        var destroyed = false;
        var started = false;
        var firstDone = false;
        var gen = 0;
        var chans = [];
        var cards = [];
        var active = 'menu';
        var lastMenu = null;
        var lastList = null;
        var shown = null;
        var timer = null;
        var showTimer = null;
        var progEls = [];       // карточки найденных передач (только при поиске)
        var progList = [];
        var progSep = null;
        var chansDone = false;

        function pad3(n) { return n < 10 ? '00' + n : (n < 100 ? '0' + n : '' + n); }

        function isActive() {
            var a = Lampa.Activity.active();
            return !!a && a.activity === self.activity;
        }

        /* ---------- правая колонка / блок под списком: что идёт и что дальше ---------- */

        function renderProg(ch) {
            var play = det.find('.ttv-det__play');
            var prog = det.find('.ttv-det__prog');
            var s = (ch.epg_id !== undefined && ch.epg_id !== null) ? SCHED[ch.epg_id] : null;
            var list = s && s.list ? s.list : null;
            var ts = nowSec();
            var cur = null, nxt = null, rest = [], i, k, p, pct, box, row;

            prog.empty();
            play.empty();

            if (list && list.length) {
                k = idxAt(list, ts);
                if (k >= 0) {
                    cur = list[k];
                    nxt = list[k + 1] || null;
                    rest = list.slice(k + 2, k + 2 + (mobile ? 2 : 6));
                } else {
                    for (i = 0; i < list.length; i++) if (list[i].start > ts) { nxt = list[i]; rest = list.slice(i + 1, i + 1 + (mobile ? 2 : 6)); break; }
                }
            }
            if (!cur && EPG.d && ch.epg_id !== undefined && ch.epg_id !== null) {
                p = EPG.d[ch.epg_id];
                if (p && p.end_time > ts) cur = { start: p.begin_time, stop: p.end_time, title: ptitle(p.name) };
            }
            if (!cur && !nxt) return;

            if (cur) {
                play.html('<span class="lb">СЕЙЧАС В ЭФИРЕ</span>');
                box = $('<div class="ttv-now"><div class="ttv-now__title"></div><div class="ttv-now__next"></div>' +
                    '<div class="ttv-now__row"><div class="ttv-prog__bar"><div></div></div><div class="ttv-now__left"></div></div></div>');
                box.find('.ttv-now__title').text(cur.title);
                box.find('.ttv-now__left').text('осталось ' + fmtLeft(cur.stop - ts));
                pct = pctOf(cur);
                box.find('.ttv-prog__bar > div').css('width', pct + '%');
                if (nxt) box.find('.ttv-now__next').text('Далее: ' + nxt.title + ' · ' + fmtHM(nxt.start));
                else box.find('.ttv-now__next').hide();
                prog.append(box);
            } else {
                play.html('<span class="lb">ДАЛЕЕ</span>');
                box = $('<div class="ttv-now"><div class="ttv-now__title"></div></div>');
                box.find('.ttv-now__title').text(nxt.title + ' · ' + fmtHM(nxt.start));
                prog.append(box);
            }

            if (rest.length) {
                box = $('<div class="ttv-sched"></div>');
                for (i = 0; i < rest.length; i++) {
                    row = $('<div class="ttv-sched__row"><div class="ttv-sched__time"></div><div class="ttv-sched__name"></div></div>');
                    row.find('.ttv-sched__time').text(fmtHM(rest[i].start));
                    row.find('.ttv-sched__name').text(rest[i].title);
                    box.append(row);
                }
                prog.append(box);
            }
        }

        // короткая строка «что сейчас» на карточке (видна на телефоне)
        function cardProg(i) {
            var ch = chans[i], p, t = '';
            if (EPG.d && ch.epg_id !== undefined && ch.epg_id !== null) {
                p = EPG.d[ch.epg_id];
                if (p && p.end_time > nowSec()) t = ptitle(p.name);
            }
            cards[i].find('.ttv-chan__prog').text(t);
        }

        function refreshCards() {
            var i;
            for (i = 0; i < cards.length; i++) cardProg(i);
        }

        function showDetails(ch) {
            shown = ch;
            det.find('.ttv-det__title').text(ch.name);
            renderProg(ch);
            // расписание грузим, когда фокус задержался (чтобы не слать запрос на каждый канал при пролистывании)
            if (showTimer) clearTimeout(showTimer);
            showTimer = setTimeout(function () {
                ensureEpg(ch, function () {
                    if (destroyed || shown !== ch || !ch.epg_id) return;
                    loadSched(ch.epg_id, function () { if (!destroyed && shown === ch) renderProg(ch); });
                });
            }, 250);
        }

        /* ---------- долгое нажатие: избранное / телепрограмма / автор ---------- */

        var menuOpen = false;

        // Меню Лампы поверх нашего экрана: после него заново рисуем то, что на экране заполняется данными
        // (строки «что идёт» на карточках и расписание справа), чтобы ничего не осталось пустым
        function repaint() {
            if (destroyed) return;
            try { refreshCards(); } catch (e) { /* ok */ }
            if (shown) { try { renderProg(shown); } catch (e2) { /* ok */ } }
        }

        function longMenu(ch, el) {
            var cached = !!(INFO[ch.id] && INFO[ch.id].d);
            if (menuOpen) return;
            menuOpen = true;
            if (!cached) noty('Загрузка…');
            loadInfo(ch.id, function (j) {
                var items = [], b = j && j.broadcaster;
                if (destroyed) { menuOpen = false; return; }
                fillInfo(ch, j);

                items.push({ title: isFav(ch.id) ? 'Убрать из избранного' : 'В избранное', act: 'fav' });
                if (ch.epg_id) items.push({ title: 'Телепрограмма', act: 'epg' });
                if (b && b.user_id && !(cat === 'author' && String(b.user_id) === author)) {
                    items.push({
                        title: 'Автор: ' + b.name,
                        subtitle: 'Открыть каналы автора' + (b.subscribers ? ' · подписчиков: ' + b.subscribers : ''),
                        act: 'author'
                    });
                }

                selectList(ch.name, items, function (a) {
                    menuOpen = false;
                    if (a.act === 'fav') {
                        var added = toggleFav(ch);
                        el.toggleClass('isfav', added);
                        noty(added ? 'Добавлено в избранное' : 'Убрано из избранного');
                        if (cat === 'fav' && !added) reload();
                        else { Lampa.Controller.toggle('content'); repaint(); }
                    } else if (a.act === 'epg') {
                        Lampa.Activity.push({ url: '', title: 'Телепрограмма', component: 'ttvrun_epg', page: 1, channel: favSnap(ch) });
                    } else if (a.act === 'author') {
                        Lampa.Activity.push({
                            url: '', title: 'Автор: ' + b.name, component: 'ttvrun_tv', page: 1,
                            cat: 'author', author: b.user_id, authorName: b.name
                        });
                    }
                }, function () {
                    menuOpen = false;
                    repaint();
                });
            });
        }

        /* ---------- передачи и записи (при поиске по названию) ---------- */

        function clearProgs() {
            var i;
            for (i = 0; i < progEls.length; i++) progEls[i].remove();
            progEls = [];
            progList = [];
            if (progSep) { progSep.remove(); progSep = null; }
        }

        function showProgDetails(r) {
            var st = recState(r, nowSec()), box, hint;
            shown = null;
            det.find('.ttv-det__title').text(ptitle(r.name));
            det.find('.ttv-det__play').html('<span class="lb"></span>').find('.lb').text(REC_TAG[st]);
            det.find('.ttv-det__prog').empty();
            box = $('<div class="ttv-now"><div class="ttv-now__title"></div><div class="ttv-now__next"></div></div>');
            box.find('.ttv-now__title').text(r.channel_name);
            box.find('.ttv-now__next').text(dayLabel(r.time_begin) + ' \u00b7 ' + fmtHM(r.time_begin) + ' \u2013 ' + fmtHM(r.etime));
            det.find('.ttv-det__prog').append(box);
            hint = st === 'live' ? 'OK \u2014 смотреть в эфире' : (st === 'rec' ? 'OK \u2014 смотреть запись' : 'OK \u2014 канал в эфире или телепрограмма');
            det.find('.ttv-det__prog').append($('<div class="ttv-sched"></div>').append($('<div class="ttv-sched__name"></div>').text(hint)));
        }

        function addProg(r, now) {
            var st = recState(r, now);
            var el = $('<div class="ttv-chan ttv-pcard selector"><div class="ttv-chan__body">' +
                '<div class="ttv-pcard__t"></div><div class="ttv-pcard__d"></div>' +
                '<div class="ttv-pcard__n"></div><div class="ttv-pcard__c"></div></div>' +
                '<div class="ttv-chan__tag"></div></div>');

            el.addClass('ttv-st-' + st);
            el.find('.ttv-pcard__t').text(fmtHM(r.time_begin));
            el.find('.ttv-pcard__d').text(dayLabel(r.time_begin));
            el.find('.ttv-pcard__n').text(ptitle(r.name));
            el.find('.ttv-pcard__c').text(r.channel_name);
            el.find('.ttv-chan__tag').text(REC_TAG[st]);
            el.on('hover:focus', function () {
                lastList = el[0];
                listBody.find('.active').removeClass('active');
                el.addClass('active');
                listScroll.update(el, true);
                showProgDetails(r);
            });
            el.on('hover:enter', function () { openRec(r); });
            progEls.push(el);
            listBody.append(el);
            return el;
        }

        function renderProgs(list) {
            var now = nowSec(), n = Math.min(list.length, PROG_MAX), added = [], i;
            clearProgs();
            if (!n) return;
            progSep = $('<div class="ttv-sep"></div>').text('Передачи и записи \u00b7 ' + (list.length > PROG_MAX ? PROG_MAX + '+' : list.length));
            listBody.append(progSep);
            for (i = 0; i < n; i++) {
                progList.push(list[i]);
                added.push(addProg(list[i], now));
            }
            if (!chans.length && chansDone) {
                // каналов с таким названием нет, но передачи нашлись
                listBody.find('.ttv-msg').remove();
                showProgDetails(progList[0]);
                if (isActive()) activate('list');
            } else if (active === 'list' && started && isActive()) {
                for (i = 0; i < added.length; i++) { try { Lampa.Controller.collectionAppend(added[i]); } catch (e) { /* ok */ } }
            }
        }

        function loadProgs() {
            var my = gen;
            if (!q || cat === 'author') return;
            epgSearch(q, function (list) {
                var out = [], i;
                if (destroyed || my !== gen || !list) return;
                if (cat === 'fav') {
                    for (i = 0; i < list.length; i++) if (isFav(list[i].channel_id)) out.push(list[i]);
                    list = out;
                }
                renderProgs(list);
            });
        }

        /* ---------- каналы ---------- */

        function addChannel(ch, append) {
            var idx = chans.length;
            var el = $('<div class="ttv-chan selector"><div class="ttv-chan__num"></div>' +
                '<div class="ttv-chan__body"><img class="ttv-chan__img"/></div>' +
                '<div class="ttv-chan__prog"></div>' +
                '<div class="ttv-chan__fav">\u2605</div>' +
                '<div class="ttv-chan__tag"></div></div>');
            var body = el.find('.ttv-chan__body');
            var img = el.find('.ttv-chan__img')[0];

            chans.push(ch);
            cards.push(el);
            el.find('.ttv-chan__num').text(pad3(idx + 1));
            if (ch.logo_tone === 'dark') el.addClass('ttv-light');
            if (ch.access && ch.access !== 'free') el.find('.ttv-chan__tag').text('VIP');
            else if (ch.moder) el.find('.ttv-chan__tag').text('МОДЕР.');
            else if (ch.hd) el.find('.ttv-chan__tag').text('HD');
            if (isFav(ch.id)) el.addClass('isfav');

            img.onerror = function () {
                var fb = $('<div class="ttv-chan__fb"></div>');
                img.style.display = 'none';
                fb.text(ch.name);
                body.append(fb);
            };
            img.onload = function () { el.addClass('loaded'); };
            if (ch.logo) img.src = ch.logo; else img.onerror();

            el.on('hover:focus', function () {
                lastList = el[0];
                listBody.find('.active').removeClass('active');
                el.addClass('active');
                listScroll.update(el, true);
                showDetails(ch);
            });
            el.on('hover:enter', function () { playChannels(chans, chans.indexOf(ch)); });
            el.on('hover:long', function () { longMenu(ch, el); });

            if (progSep && progSep.parent().length) progSep.before(el); else listBody.append(el);
            cardProg(idx);
            if (append) { try { Lampa.Controller.collectionAppend(el); } catch (e) { /* ok */ } }
        }

        function allowAdult() {
            return !!q || cat === '9' || cat === '-3' || cat === 'fav' || cat === 'author';
        }

        function filterQ(list) {
            var out = [], i, k = q.toLowerCase();
            if (!k) return list;
            for (i = 0; i < list.length; i++) if (String(list[i].name).toLowerCase().indexOf(k) > -1) out.push(list[i]);
            return out;
        }

        function onList(list, tot, first) {
            var i, added = 0;
            total = tot;
            offset += list.length;
            for (i = 0; i < list.length; i++) {
                if (list[i].adult && !allowAdult()) continue;
                addChannel(list[i], !first && active === 'list');
                added++;
            }
            loading = false;
            if (first) {
                chansDone = true;
                if (!added && progEls.length) showProgDetails(progList[0]);
                else if (!added) listBody.append($('<div class="ttv-msg"></div>').text(cat === 'fav'
                    ? 'Избранное пусто. Долгое нажатие на канал → «В избранное»' : 'Ничего не найдено'));
                else showDetails(chans[0]);
                self.activity.loader(false);
                if (!firstDone) { firstDone = true; self.activity.toggle(); }
                else if ((added || progEls.length) && isActive()) activate('list');
                else if (isActive()) activate('menu');
            }
            if (added) loadEpg(function () { if (!destroyed) { refreshCards(); if (shown) renderProg(shown); } });
        }

        function onFail(e, first) {
            loading = false;
            if (first) {
                chansDone = true;
                listBody.append($('<div class="ttv-msg"></div>').text(errText(e)));
                self.activity.loader(false);
                if (!firstDone) { firstDone = true; self.activity.toggle(); }
            } else noty(errText(e));
        }

        function more(first) {
            if (loading || destroyed) return;
            if (!first && offset >= total) return;
            loading = true;
            if (first) loadProgs();

            var my = gen;
            var p = { limit: PAGE, offset: offset };

            // избранное — из локального хранилища (асинхронно, чтобы create() успел вернуться)
            if (cat === 'fav') {
                setTimeout(function () {
                    var l;
                    if (destroyed || my !== gen) return;
                    l = filterQ(favList());
                    onList(l, l.length, first);
                }, 0);
                return;
            }

            // каналы автора — одним списком
            if (cat === 'author') {
                loadAuthor(author, function (l) {
                    if (destroyed || my !== gen) return;
                    l = filterQ(l);
                    onList(l, l.length, first);
                }, function (e) {
                    if (destroyed || my !== gen) return;
                    onFail(e, first);
                });
                return;
            }

            if (cat !== '') p.category = cat;
            if (q) p.search = q;
            if (cat === '-3' || !(cat !== '' && Number(cat) < 0)) {
                p.sort = 'name';
                p.order_dir = 'asc';
            }

            request(API_TV + '/api/channels' + qs(p), function (j) {
                if (destroyed || my !== gen) return;
                onList(j.channels || [], j.total || 0, first);
            }, function (e) {
                if (destroyed || my !== gen) return;
                loading = false;
                if (first) {
                    chansDone = true;
                    listBody.append($('<div class="ttv-msg"></div>').text(errText(e)));
                    self.activity.loader(false);
                    if (!firstDone) { firstDone = true; self.activity.toggle(); }
                } else noty(errText(e));
            });
        }

        function reload() {
            gen++;
            offset = 0;
            total = 0;
            loading = false;
            chans = [];
            cards = [];
            lastList = null;
            shown = null;
            chansDone = false;
            clearProgs();
            listBody.empty();
            det.find('.ttv-det__title').empty();
            det.find('.ttv-det__play').empty();
            det.find('.ttv-det__prog').empty();
            self.activity.loader(true);
            more(true);
        }

        /* ---------- категории + поиск ---------- */

        function menuItem(title, val) {
            var el = $('<div class="ttv-menu__item selector"></div>');
            el.text(title);
            if (cat === val) { el.addClass('active'); lastMenu = el[0]; }
            el.on('hover:focus', function () { lastMenu = el[0]; menuScroll.update(el, true); });
            el.on('hover:enter', function () {
                if (cat === val && chans.length) return activate('list');
                cat = val;
                menuList.find('.active').removeClass('active');
                el.addClass('active');
                reload();
            });
            menuList.append(el);
        }

        function buildMenu() {
            getCats(function (cats) {
                var i, c;
                if (destroyed) return;
                menuList.empty();
                menuItem('\u2605 Избранное', 'fav');
                if (author) menuItem('Автор: ' + authorName, 'author');
                menuItem('Все каналы', '');
                for (i = 0; i < cats.length; i++) {
                    c = cats[i];
                    if (c.id === -1) continue;
                    menuItem(c.name, String(c.id));
                }
                if (started && active === 'menu' && isActive()) activate('menu');
            });
        }

        function pickSearch() {
            Lampa.Input.edit({ free: true, title: 'Поиск каналов и передач', nosave: true, value: q }, function (v) {
                v = trim(v);
                if (v !== q) {
                    q = v;
                    menuList.find('.active').removeClass('active');
                    reload();
                } else Lampa.Controller.toggle('content');
            });
        }

        /* ---------- управление ---------- */

        function column(name) {
            var scroll = name === 'menu' ? menuScroll : listScroll;
            return {
                toggle: function () {
                    Lampa.Controller.collectionSet(scroll.render());
                    Lampa.Controller.collectionFocus((name === 'menu' ? lastMenu : lastList) || false, scroll.render());
                },
                left: function () {
                    if (mobile) {
                        if (Navigator.canmove('left')) Navigator.move('left');
                        else Lampa.Controller.toggle('menu');
                        return;
                    }
                    if (name === 'list') activate('menu');
                    else Lampa.Controller.toggle('menu');
                },
                right: function () {
                    if (mobile) { if (Navigator.canmove('right')) Navigator.move('right'); return; }
                    if (name === 'menu') { if (chans.length) activate('list'); }
                },
                up: function () {
                    if (Navigator.canmove('up')) Navigator.move('up');
                    else if (mobile && name === 'list') activate('menu');
                    else Lampa.Controller.toggle('head');
                },
                down: function () {
                    if (Navigator.canmove('down')) Navigator.move('down');
                    else if (mobile && name === 'menu' && chans.length) activate('list');
                },
                back: function () { Lampa.Activity.backward(); }
            };
        }

        function activate(name) {
            active = name;
            Lampa.Controller.add('content', column(name));
            Lampa.Controller.toggle('content');
        }

        searchBtn.on('hover:focus', function () { lastMenu = searchBtn[0]; menuScroll.update(searchBtn, true); });
        searchBtn.on('hover:enter', pickSearch);

        this.create = function () {
            addStyle();
            self.activity.loader(true);
            syncTime(function () { });
            menuHead.append(searchBtn);
            menuBody.append(menuHead).append(menuList);
            menuScroll.append(menuBody);
            listScroll.append(listBody);
            if (!mobile) { try { menuScroll.minus(); listScroll.minus(); } catch (e) { /* ok */ } }
            listScroll.onEnd = function () { more(false); };
            html.find('.ttv-content__menu').append(menuScroll.render());
            html.find('.ttv-content__list').append(listScroll.render());
            html.find('.ttv-content__det').append(det);
            buildMenu();
            more(true);
            timer = setInterval(function () {
                if (destroyed) return;
                loadEpg(function () { refreshCards(); });
                if (shown) renderProg(shown);
            }, 30000);
            return this.render();
        };

        this.start = function () {
            if (!isActive()) return;
            started = true;
            activate(active);
        };

        this.pause = function () { };
        this.stop = function () { };
        this.render = function () { return html; };
        this.destroy = function () {
            destroyed = true;
            if (timer) clearInterval(timer);
            if (showTimer) clearTimeout(showTimer);
            try { menuScroll.destroy(); } catch (e) { /* ok */ }
            try { listScroll.destroy(); } catch (e2) { /* ok */ }
            html.remove();
        };
    }

    /* ------------------------------------------------ Телепрограмма канала */

    function EpgComponent(object) {
        var self = this;
        var ch = object.channel || {};
        var scroll = new Lampa.Scroll({ mask: true, over: true, step: 250 });
        var html = $('<div class="ttv-epg"></div>');
        var head = $('<div class="ttv-epg__head"><div class="ttv-epg__logo"><img/></div>' +
            '<div class="ttv-epg__titles"><div class="ttv-epg__name"></div><div class="ttv-epg__sub">Телепрограмма</div></div></div>');
        var body = $('<div class="ttv-epg__list"></div>');
        var last = null;
        var destroyed = false;
        var timer = null;
        var bars = [];

        function build(list) {
            var ts = nowSec(), day = '', nowRow = null, i, p, dl, row, bar;
            body.empty();
            bars = [];
            last = null;
            if (!list.length) {
                body.append($('<div class="ttv-msg"></div>').text('Телепрограммы для этого канала нет'));
                return;
            }
            for (i = 0; i < list.length; i++) {
                p = list[i];
                dl = dayLabel(p.start);
                if (dl !== day) {
                    day = dl;
                    body.append($('<div class="ttv-epg__date"></div>').text(dl));
                }
                row = $('<div class="ttv-epg__row selector"><div class="ttv-epg__time"></div>' +
                    '<div class="ttv-epg__body"><div class="ttv-epg__title"></div></div></div>');
                row.find('.ttv-epg__time').text(fmtHM(p.start));
                row.find('.ttv-epg__title').text(p.title);
                if (p.stop <= ts) row.addClass('past');
                if (ts >= p.start && ts < p.stop) {
                    row.addClass('now');
                    row.find('.ttv-epg__title').prepend('<span class="lb">В ЭФИРЕ</span>');
                    bar = $('<div class="ttv-epg__bar"><div></div></div>');
                    bar.find('div').css('width', pctOf(p) + '%');
                    row.find('.ttv-epg__body').append(bar);
                    bars.push({ el: bar.find('div'), prog: p });
                    row.on('hover:enter', function () { playChannels([ch], 0); });
                    nowRow = row;
                }
                row.on('hover:focus', (function (r) {
                    return function () { last = r[0]; scroll.update(r, true); };
                })(row));
                body.append(row);
            }
            if (nowRow) last = nowRow[0];
        }

        function finish() {
            self.activity.loader(false);
            self.activity.toggle();
        }

        this.create = function () {
            var img = head.find('img')[0];
            addStyle();
            self.activity.loader(true);
            head.find('.ttv-epg__name').text(ch.name || '');
            if (ch.logo_tone === 'dark') head.find('.ttv-epg__logo').addClass('ttv-lightbg');
            if (ch.logo) {
                img.onerror = function () { img.style.display = 'none'; };
                img.src = ch.logo;
            } else img.style.display = 'none';
            scroll.append(head);
            scroll.append(body);
            html.append(scroll.render());

            ensureEpg(ch, function () {
                if (destroyed) return;
                if (!ch.epg_id) { build([]); return finish(); }
                loadGuide(ch.epg_id, function (list) {
                    if (destroyed) return;
                    build(list);
                    finish();
                });
            });

            timer = setInterval(function () {
                var i;
                for (i = 0; i < bars.length; i++) bars[i].el.css('width', pctOf(bars[i].prog) + '%');
            }, 20000);
            return this.render();
        };

        this.start = function () {
            if (Lampa.Activity.active().activity !== this.activity) return;
            Lampa.Controller.add('content', makeController(scroll, function () { return last; }, function () {
                Lampa.Activity.backward();
            }));
            Lampa.Controller.toggle('content');
        };

        this.pause = function () { };
        this.stop = function () { };
        this.render = function () { return html; };
        this.destroy = function () {
            destroyed = true;
            if (timer) clearInterval(timer);
            try { scroll.destroy(); } catch (e) { /* ok */ }
            html.remove();
        };
    }

    /* ---------------------------------------------------- Фильмы: функции */

    var collCache = null;
    var genreCache = null;
    var countryCache = null;

    var LINE = 14;          // карточек в ленте (дальше — кнопка «Ещё» и сетка)
    var LINES_FIRST = 3;    // сколько лент сразу на вкладке категории: быстрее первый экран
    var BG_LINES = 9;       // сколько лент дорисовать в фоне сразу после первого экрана (одной волной, без ожидания пачек)
    var PREFETCH = 12;      // сколько следующих лент запросить заранее: к моменту прокрутки они уже в памяти
    var LINES_STEP = 3;     // сколько лент подгружать при прокрутке вниз
    var LINE_TTL = 600000;  // ленты держим в памяти 10 минут
    var PAGE_TTL = 300000;  // страницы сетки — 5 минут
    var META_TTL = 1800000; // подборки в хранилище — 30 минут
    var DICT_TTL = 86400000; // жанры и страны — сутки
    var COMP = 'ttvrun_films';

    var CAT_LABEL = { film: 'Фильмы', serial: 'Сериалы', animation: 'Мультфильмы' };
    var CATS = ['film', 'serial', 'animation'];
    var STD = { all: 1, film: 1, serial: 1, animation: 1 };
    var TABS = [
        { id: 'all', title: 'Все' },
        { id: 'film', title: 'Фильмы' },
        { id: 'serial', title: 'Сериалы' },
        { id: 'animation', title: 'Мультфильмы' },
        { id: 'fav', title: 'Избранное' }
    ];
    var ORDERS = [
        { key: '', label: 'По умолчанию' },
        { key: 'popularity', label: 'Популярные' },
        { key: 'air_date', label: 'Новинки' },
        { key: 'year', label: 'Году выпуска' },
        { key: 'encode_date', label: 'Дате добавления' },
        { key: 'rating_kp', label: 'Рейтинг КиноПоиск' },
        { key: 'rating_imdb', label: 'Рейтинг IMDb' },
        { key: 'name', label: 'По алфавиту' },
        { key: 'views', label: 'Просмотрам' },
        { key: 'random', label: 'Случайно' }
    ];
    // у каких сортировок есть направление и какое по умолчанию
    var ORDER_DIR = { air_date: 'desc', year: 'desc', encode_date: 'desc', rating_kp: 'desc', rating_imdb: 'desc', name: 'asc', views: 'desc' };
    var CUR_YEAR = new Date().getFullYear();
    var YEARS = [
        { label: 'Любой', from: '', to: '' },
        { label: '2020-е', from: '2020', to: String(CUR_YEAR) },
        { label: '2010-е', from: '2010', to: '2019' },
        { label: '2000-е', from: '2000', to: '2009' },
        { label: '1990-е', from: '1990', to: '1999' },
        { label: '1980-е', from: '1980', to: '1989' },
        { label: '1970-е', from: '1970', to: '1979' },
        { label: '1960-е', from: '1960', to: '1969' },
        { label: 'До 1960', from: '1900', to: '1959' }
    ];
    var RATINGS = [
        { label: 'Любой', val: '' },
        { label: 'от 5', val: '5' },
        { label: 'от 6', val: '6' },
        { label: 'от 7', val: '7' },
        { label: 'от 8', val: '8' },
        { label: 'от 9', val: '9' }
    ];
    // всё, что настраивается фильтром (кроме раздела coll)
    var FKEYS = ['order', 'order_dir', 'genre_inc', 'genre_exc', 'genre_combo', 'year_from', 'year_to', 'rating_from', 'country'];

    function getCollections(cb, fail) {
        var c;
        if (collCache) return cb(collCache);
        c = pget('ttvrun_c_coll', META_TTL);
        if (c) { collCache = c; return cb(collCache); }
        request(API_FILMS + '/api/films/collections', function (j) {
            collCache = j.collections || [];
            pset('ttvrun_c_coll', collCache);
            cb(collCache);
        }, function (e) { if (fail) fail(e); else noty(errText(e)); });
    }

    function getGenres(cb, fail) {
        var c;
        if (genreCache) return cb(genreCache);
        c = pget('ttvrun_c_genre', DICT_TTL);
        if (c) { genreCache = c; return cb(genreCache); }
        request(API_FILMS + '/api/films/genres', function (j) {
            genreCache = j.genres || [];
            pset('ttvrun_c_genre', genreCache);
            cb(genreCache);
        }, function (e) { if (fail) fail(e); else noty(errText(e)); });
    }

    function getCountries(cb, fail) {
        var c;
        if (countryCache) return cb(countryCache);
        c = pget('ttvrun_c_country', DICT_TTL);
        if (c) { countryCache = c; return cb(countryCache); }
        request(API_FILMS + '/api/films/countries', function (j) {
            countryCache = j.countries || [];
            pset('ttvrun_c_country', countryCache);
            cb(countryCache);
        }, function (e) { if (fail) fail(e); else noty(errText(e)); });
    }

    function fileLabel(f, fl) {
        var s = f.name;
        if (fl.season || fl.episode) {
            s += ' — ' + (fl.season ? 'S' + pad(fl.season) : '') + (fl.episode ? 'E' + pad(fl.episode) : '');
        }
        return s;
    }

    function fileInfo(fl) {
        var a = [];
        if (fl.hd_standard) a.push(fl.hd_standard);
        else if (fl.quality) a.push(fl.quality);
        if (fl.duration) a.push(Math.round(fl.duration / 60) + ' мин');
        return a.join(' · ');
    }

    function playFiles(f, list, idx) {
        var pl = [], i;
        for (i = 0; i < list.length; i++) pl.push({ title: fileLabel(f, list[i]), url: list[i].url });
        Lampa.Player.play(pl[idx]);
        Lampa.Player.playlist(pl);
    }

    function showEpisodes(f, list) {
        list.sort(function (a, b) { return (a.episode || 0) - (b.episode || 0); });
        var items = [], i, fl;
        for (i = 0; i < list.length; i++) {
            fl = list[i];
            items.push({
                title: (fl.episode ? fl.episode + '. ' : '') + fl.name,
                subtitle: fileInfo(fl),
                idx: i
            });
        }
        selectList(f.name, items, function (a) { playFiles(f, list, a.idx); });
    }

    function chooseFile(f, files) {
        var list = [], i, fl;
        for (i = 0; i < files.length; i++) if (files[i].url) list.push(files[i]);
        if (!list.length) return noty('Нет доступных файлов');
        if (list.length === 1) return playFiles(f, list, 0);

        var seasons = {}, keys = [], serial = false, key;
        for (i = 0; i < list.length; i++) {
            fl = list[i];
            if (fl.season || fl.episode) serial = true;
            key = fl.season || 0;
            if (!seasons[key]) { seasons[key] = []; keys.push(key); }
            seasons[key].push(fl);
        }

        if (!serial) {
            var items = [];
            for (i = 0; i < list.length; i++) items.push({ title: list[i].name, subtitle: fileInfo(list[i]), idx: i });
            return selectList(f.name, items, function (a) { playFiles(f, list, a.idx); });
        }

        keys.sort(function (a, b) { return a - b; });
        if (keys.length === 1) return showEpisodes(f, seasons[keys[0]]);

        var sitems = [];
        for (i = 0; i < keys.length; i++) {
            sitems.push({
                title: keys[i] ? 'Сезон ' + keys[i] : 'Без сезона',
                subtitle: seasons[keys[i]].length + ' серий',
                key: keys[i]
            });
        }
        selectList(f.name, sitems, function (a) {
            setTimeout(function () { showEpisodes(f, seasons[a.key]); }, 50);
        });
    }

    function openFilm(f) {
        noty('Загрузка…');
        request(API_FILMS + '/api/films/' + f.id + '/files', function (j) {
            chooseFile(f, j.files || []);
        }, function (e) { noty(errText(e)); }, { hi: true });
    }

    /* ------------------------------------- Фильмы: состояние фильтра, карточки */

    function csv(s) {
        var a = s ? String(s).split(',') : [], out = [], i;
        for (i = 0; i < a.length; i++) if (a[i] !== '') out.push(a[i]);
        return out;
    }

    function inList(arr, v) {
        var i;
        for (i = 0; i < arr.length; i++) if (String(arr[i]) === String(v)) return true;
        return false;
    }

    function toggleIn(arr, v) {
        var i;
        for (i = 0; i < arr.length; i++) if (String(arr[i]) === String(v)) { arr.splice(i, 1); return; }
        arr.push(String(v));
    }

    // из параметров активности — в плоское состояние (все значения строки, пусто = не задано)
    function fstate(o) {
        var s = { coll: o && o.coll ? String(o.coll) : 'all' }, i, v;
        for (i = 0; i < FKEYS.length; i++) {
            v = o ? o[FKEYS[i]] : '';
            s[FKEYS[i]] = (v === undefined || v === null) ? '' : String(v);
        }
        return s;
    }

    function copyState(s) {
        var o = {}, k;
        for (k in s) if (s.hasOwnProperty(k)) o[k] = s[k];
        return o;
    }

    function hasFilters(st) {
        var i;
        for (i = 0; i < FKEYS.length; i++) if (st[FKEYS[i]] !== '') return true;
        return false;
    }

    // ленты — только для «чистых» вкладок; любая подборка/сортировка/фильтр открывает сетку
    function isLinesState(st) { return !!STD[st.coll] && !hasFilters(st); }

    function findCol(cols, id) {
        var i;
        for (i = 0; i < cols.length; i++) if (cols[i].id === id) return cols[i];
        return null;
    }

    function tabOf(coll, cols) {
        var c;
        if (STD[coll] || coll === 'fav') return coll;
        c = findCol(cols, coll);
        return c && c.category ? c.category : 'all';
    }

    function tabTitle(id) {
        var i;
        for (i = 0; i < TABS.length; i++) if (TABS[i].id === id) return TABS[i].title;
        return id;
    }

    function collLabel(cols, id) {
        var c;
        if (STD[id] || id === 'fav') return tabTitle(id);
        c = findCol(cols, id);
        if (!c) return id;
        return CAT_LABEL[c.category] ? c.title + ' · ' + CAT_LABEL[c.category] : c.title;
    }

    function orderLabel(st) {
        var i, dir, lb = 'По умолчанию';
        for (i = 0; i < ORDERS.length; i++) if (ORDERS[i].key === st.order) lb = ORDERS[i].label;
        dir = ORDER_DIR[st.order] ? (st.order_dir || ORDER_DIR[st.order]) : '';
        return lb + (dir ? (dir === 'asc' ? ' ↑' : ' ↓') : '');
    }

    function namesLabel(csvStr, list) {
        var ids = csv(csvStr), names = [], i, k;
        if (!ids.length) return 'любые';
        for (i = 0; i < ids.length; i++) {
            for (k = 0; k < list.length; k++) if (String(list[k].id) === ids[i]) names.push(list[k].name);
        }
        return names.length && names.length <= 2 ? names.join(', ') : 'выбрано: ' + ids.length;
    }

    function yearLabel(st) {
        var i;
        if (!st.year_from && !st.year_to) return 'любой';
        for (i = 1; i < YEARS.length; i++) if (YEARS[i].from === st.year_from && YEARS[i].to === st.year_to) return YEARS[i].label;
        return (st.year_from || '…') + '–' + (st.year_to || '…');
    }

    function countryLabel(st) {
        var a = csv(st.country);
        if (!a.length) return 'любая';
        return a.length <= 2 ? a.join(', ') : 'выбрано: ' + a.length;
    }

    function stateTitle(st, cols) {
        var parts = [], i, k, c, gs;
        if (st.coll !== 'all') parts.push(collLabel(cols, st.coll));
        if (st.order) parts.push(orderLabel(st));
        if (csv(st.genre_inc).length) {
            gs = [];
            for (i = 0; i < csv(st.genre_inc).length; i++) {
                if (genreCache) for (k = 0; k < genreCache.length; k++) if (String(genreCache[k].id) === csv(st.genre_inc)[i]) gs.push(genreCache[k].name);
            }
            parts.push(gs.length ? gs.join(', ') : 'Жанры');
        }
        if (st.year_from || st.year_to) parts.push(yearLabel(st));
        if (st.rating_from) parts.push('рейтинг ' + st.rating_from + '+');
        if (csv(st.country).length) parts.push(csv(st.country).join(', '));
        c = parts.join(' · ');
        return c || 'Торрент-Фильмы';
    }

    // состояние -> параметры запроса /api/films
    function apiParams(st) {
        var p = { collection: st.coll || 'all' };
        if (st.order) {
            p.order = st.order;
            if (ORDER_DIR[st.order] && st.order_dir) p.order_dir = st.order_dir;
        }
        if (st.genre_inc) p.genre_inc = st.genre_inc;
        if (st.genre_exc) p.genre_exc = st.genre_exc;
        if (st.genre_combo === '1' && csv(st.genre_inc).length > 1) p.genre_combo = '1';
        if (st.year_from) p.year_from = st.year_from;
        if (st.year_to) p.year_to = st.year_to;
        if (st.rating_from) p.rating_from = st.rating_from;
        if (st.country) p.country = st.country;
        return p;
    }

    // открыть состояние: replace — подменяет текущую страницу (фильтр), push — новая (кнопка «Ещё»)
    function openState(st, push) {
        getCollections(function (cols) {
            var o = { url: '', component: COMP, page: 1, title: stateTitle(st, cols), coll: st.coll || 'all' }, i;
            for (i = 0; i < FKEYS.length; i++) o[FKEYS[i]] = st[FKEYS[i]] || '';
            if (push) Lampa.Activity.push(o);
            else Lampa.Activity.replace(o);
        });
    }

    function poster(url) {
        if (!url) return './img/img_broken.svg';
        return String(url);
    }

    // фильм сайта -> обычная карточка Лампы (вертикальный постер, оценка, год).
    // id с префиксом, чтобы не пересекаться с TMDB-закладками/историей Лампы
    var FILM_BY_KEY = {};
    function filmKey(title, year) { return trim(title) + '|' + trim(year); }

    function toCard(f) {
        var kp = parseFloat(f.kp_rating), im = parseFloat(f.imdb_rating);
        var p = poster(f.poster);
        FILM_BY_KEY[filmKey(f.name, f.year || '')] = f;
        return {
            id: 'ttv' + f.id,
            title: f.name,
            original_title: 'ttv:' + f.id,
            release_date: f.year ? f.year + '-01-01' : '',
            vote_average: kp > 0 ? kp : (im > 0 ? im : 0),
            poster: p,
            img: p,
            background_image: p,
            ttv_film: f
        };
    }

    function toCards(films) {
        var out = [], i;
        for (i = 0; i < films.length; i++) out.push(toCard(films[i]));
        return out;
    }

    /* ------------------------------------- Фильмы: избранное (добавить / убрать) */

    // id -> true/false: что уже меняли в этой сессии (в закэшированных лентах флаг f.fav может быть старым)
    var FAVS = {};

    function filmFav(f) {
        return FAVS.hasOwnProperty(f.id) ? FAVS[f.id] : !!f.fav;
    }

    // POST /api/films/{id}/favourite — добавить, DELETE — убрать. Нужен вход в аккаунт.
    // Сам запрос уходит воркеру как простой POST (text/plain, без preflight), нужный метод — в параметре m;
    // воркер шлёт его на сайт с сессией и заголовком x-csrf-token
    function favCall(f, on, ok, fail) {
        var x = new XMLHttpRequest();
        x.open('POST', WORKER + '/?m=' + (on ? 'POST' : 'DELETE') + '&url=' + encodeURIComponent(API_FILMS + '/api/films/' + f.id + '/favourite'), true);
        x.timeout = 15000;
        x.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
        x.onload = function () {
            var j = null;
            try { j = JSON.parse(x.responseText); } catch (e) { j = null; }
            if (x.status >= 200 && x.status < 300 && j && j.success) ok(!!j.favourite);
            else fail({ code: codeFrom(x.responseText) || ('http_' + x.status), status: x.status });
        };
        x.onerror = function () { fail({ code: 'network_error', status: 0 }); };
        x.ontimeout = function () { fail({ code: 'timeout', status: 0 }); };
        x.send('');
    }

    function toggleFilmFav(f, done) {
        var want = !filmFav(f);
        favCall(f, want, function (state) {
            FAVS[f.id] = state;
            f.fav = state;
            noty(state ? 'Добавлено в избранное' : 'Убрано из избранного');
            scanMarks(true);
            if (done) done(state);
        }, function (e) {
            noty(errText(e));
        });
    }

    // открыта сетка «Избранное» — перерисовать, чтобы убранный фильм исчез
    function refreshFavGrid() {
        var a = null;
        try { a = Lampa.Activity.active(); } catch (e) { a = null; }
        if (a && a.component === COMP && a.coll === 'fav') openState(fstate(a), false);
    }

    // долгое нажатие ОК на карточке
    var MENU_AT = 0;
    function filmMenu(f) {
        var on = filmFav(f);
        if (Date.now() - MENU_AT < 1000) return;
        MENU_AT = Date.now();
        selectList(f.name, [
            { title: 'Смотреть', act: 'play' },
            { title: on ? 'Убрать из избранного' : 'В избранное', act: 'fav' }
        ], function (a) {
            try { Lampa.Controller.toggle('content'); } catch (e) { /* ok */ }
            if (a.act === 'play') {
                setTimeout(function () { openFilm(f); }, 50);
                return;
            }
            toggleFilmFav(f, function (state) { if (!state) refreshFavGrid(); });
        });
    }

    var CARD_EVENTS = {
        onEnter: function (target, d) { if (LONG_ACTIVE) return; if (d && d.ttv_film) openFilm(d.ttv_film); },
        onMenu: function (target, d) { if (d && d.ttv_film) filmMenu(d.ttv_film); }
    };


    /* ------------------------------ Фильмы: долгое касание на телефоне */

    var LONG_ACTIVE = false;

    function bindFilm(el, f) {
        try {
            if (el && el.nodeType !== 1 && el[0]) el = el[0];
            if (el && el.nodeType === 1) el.__ttvFilm = f;
        } catch (e) { /* ok */ }
    }

    // карточка нашего раздела? (раздел «Фильмы» или лента «Фильмы и сериалы» в поиске)
    function ourArea(card) {
        var a = null, p = card, t;
        try { a = Lampa.Activity.active(); } catch (e) { a = null; }
        if (a && a.component === COMP) return true;
        while (p && p !== document.body) {
            if (p.classList && p.classList.contains('items-line')) {
                t = p.querySelector('.items-line__title');
                return !!t && trim(t.textContent) === 'Фильмы и сериалы';
            }
            p = p.parentNode;
        }
        return false;
    }

    function filmFromTarget(el) {
        var c = el, t, y;
        while (c && c !== document.body) {
            if (c.classList && c.classList.contains('card')) break;
            c = c.parentNode;
        }
        if (!c || c === document.body) return null;
        if (c.__ttvFilm) return c.__ttvFilm;
        if (!ourArea(c)) return null;
        t = c.querySelector('.card__title');
        y = c.querySelector('.card__age');
        if (!t) return null;
        return FILM_BY_KEY[filmKey(t.textContent, y ? y.textContent : '')] || FILM_BY_KEY[filmKey(t.textContent, '')] || null;
    }

    /* ------------------------------ Фильмы: значок «в избранном» на карточках */

    var HEART = '<svg viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>';

    function markCard(c, force) {
        var f, b, host, on;
        if (!force && c.__ttvDone) return;
        f = filmFromTarget(c);
        if (!f) return;
        c.__ttvDone = 1;
        on = filmFav(f);
        b = c.querySelector('.ttv-fav');
        if (on && !b) {
            host = c.querySelector('.card__view') || c;
            b = document.createElement('div');
            b.className = 'ttv-fav';
            b.innerHTML = HEART;
            host.appendChild(b);
        } else if (!on && b && b.parentNode) {
            b.parentNode.removeChild(b);
        }
    }

    function scanMarks(force) {
        var list, i;
        try {
            list = document.querySelectorAll('.card');
            for (i = 0; i < list.length; i++) markCard(list[i], force);
        } catch (e) { /* ok */ }
    }

    function addFavMarks() {
        var timer = 0;
        if (window.ttvrun_marks) return;
        window.ttvrun_marks = true;
        if (!window.MutationObserver) return;
        new MutationObserver(function () {
            if (timer) return;
            timer = setTimeout(function () { timer = 0; scanMarks(false); }, 150);
        }).observe(document.body, { childList: true, subtree: true });
        scanMarks(false);
    }

    function addTouchLong() {
        var timer = 0, sx = 0, sy = 0;
        if (window.ttvrun_touch_long) return;
        window.ttvrun_touch_long = true;

        function stop() { if (timer) { clearTimeout(timer); timer = 0; } }

        document.addEventListener('touchstart', function (e) {
            var t = e.touches && e.touches[0], f;
            stop();
            if (!t || e.touches.length > 1) return;
            f = filmFromTarget(e.target);
            if (!f) return;
            sx = t.clientX; sy = t.clientY;
            timer = setTimeout(function () {
                timer = 0;
                LONG_ACTIVE = true;
                filmMenu(f);
            }, 550);
        }, true);

        document.addEventListener('touchmove', function (e) {
            var t = e.touches && e.touches[0];
            if (t && (Math.abs(t.clientX - sx) > 10 || Math.abs(t.clientY - sy) > 10)) stop();
        }, true);

        function release(e) {
            stop();
            if (LONG_ACTIVE) {
                // не даём отпусканию пальца превратиться в клик по карточке или по пункту меню
                if (e && e.cancelable) { try { e.preventDefault(); } catch (x) { /* ok */ } }
                setTimeout(function () { LONG_ACTIVE = false; }, 400);
            }
        }
        document.addEventListener('touchend', release, true);
        document.addEventListener('touchcancel', release, true);
    }

    function rightFilterOn() {
        var tv = true;
        try { tv = Lampa.Platform.screen('tv'); } catch (e) { tv = true; }
        if (!tv) return false;
        return true;
    }

    /* ------------------------------------------- Фильмы: панель фильтров */

    function backToContent() { try { Lampa.Controller.toggle('content'); } catch (e) { /* ok */ } }

    function pickOne(title, items, st, onPick) {
        Lampa.Select.show({
            title: title,
            items: items,
            onBack: function () { filterMenu(st); },
            onSelect: function (a) { onPick(a); }
        });
    }

    // список с галочками: изменения применяются, когда панель закрыли
    function pickMany(title, list, st, key, withCombo) {
        var cur = csv(st[key]), combo = st.genre_combo === '1', changed = false, items = [], i;
        if (withCombo) {
            items.push({
                title: 'Все выбранные сразу', subtitle: 'иначе — любой из выбранных',
                checkbox: true, checked: combo,
                onCheck: function (a) { combo = !!a.checked; changed = true; }
            });
        }
        list.forEach(function (g) {
            items.push({
                title: g.name, checkbox: true, checked: inList(cur, g.id),
                onCheck: function () { toggleIn(cur, g.id); changed = true; }
            });
        });
        if (!list.length) items.push({ title: 'Список недоступен', noenter: true });
        Lampa.Select.show({
            title: title,
            items: items,
            onBack: function () {
                var s2, other, keep = [];
                if (!changed) return filterMenu(st);
                s2 = copyState(st);
                s2[key] = cur.join(',');
                if (withCombo) s2.genre_combo = (combo && cur.length > 1) ? '1' : '';
                // жанр не может быть сразу и в «включить», и в «исключить»
                if (key === 'genre_inc' || key === 'genre_exc') {
                    other = key === 'genre_inc' ? 'genre_exc' : 'genre_inc';
                    csv(s2[other]).forEach(function (id) { if (!inList(cur, id)) keep.push(id); });
                    s2[other] = keep.join(',');
                }
                backToContent();
                setTimeout(function () { openState(s2, false); }, 30);
            }
        });
    }

    function subMenu(act, st, cols, genres) {
        var s2, items = [], i, tab = tabOf(st.coll, cols);

        if (act === 'tab') {
            for (i = 0; i < TABS.length; i++) {
                if (TABS[i].id === 'fav' && !findCol(cols, 'fav')) continue;
                items.push({ title: TABS[i].title, val: TABS[i].id, selected: tab === TABS[i].id && (STD[st.coll] || st.coll === 'fav') });
            }
            return pickOne('Раздел', items, st, function (a) {
                s2 = copyState(st);
                s2.coll = a.val;
                openState(s2, false);
            });
        }

        if (act === 'coll') {
            items.push({ title: 'Все подборки', val: tab, selected: !!STD[st.coll] });
            for (i = 0; i < cols.length; i++) {
                if (cols[i].kind === 'extended' && cols[i].category === tab) {
                    items.push({ title: cols[i].title, val: cols[i].id, selected: st.coll === cols[i].id });
                }
            }
            return pickOne('Подборка', items, st, function (a) {
                s2 = copyState(st);
                s2.coll = a.val;
                openState(s2, false);
            });
        }

        if (act === 'order') {
            for (i = 0; i < ORDERS.length; i++) items.push({ title: ORDERS[i].label, key: ORDERS[i].key, selected: st.order === ORDERS[i].key });
            if (st.order && ORDER_DIR[st.order]) {
                items.push({ title: 'Направление', separator: true });
                items.push({
                    title: (st.order_dir || ORDER_DIR[st.order]) === 'asc' ? 'По возрастанию ↑' : 'По убыванию ↓',
                    subtitle: 'нажмите, чтобы сменить', dir: true
                });
            }
            return pickOne('Сортировка', items, st, function (a) {
                var d;
                s2 = copyState(st);
                if (a.dir) {
                    d = (st.order_dir || ORDER_DIR[st.order]) === 'asc' ? 'desc' : 'asc';
                    s2.order_dir = d === ORDER_DIR[st.order] ? '' : d;
                } else {
                    s2.order = a.key;
                    s2.order_dir = '';
                }
                openState(s2, false);
            });
        }

        if (act === 'genre_inc') return pickMany('Жанры', genres, st, 'genre_inc', true);
        if (act === 'genre_exc') return pickMany('Исключить жанры', genres, st, 'genre_exc', false);

        if (act === 'year') {
            for (i = 0; i < YEARS.length; i++) {
                items.push({ title: YEARS[i].label, idx: i, selected: YEARS[i].from === st.year_from && YEARS[i].to === st.year_to });
            }
            return pickOne('Год выпуска', items, st, function (a) {
                s2 = copyState(st);
                s2.year_from = YEARS[a.idx].from;
                s2.year_to = YEARS[a.idx].to;
                openState(s2, false);
            });
        }

        if (act === 'rating') {
            for (i = 0; i < RATINGS.length; i++) items.push({ title: RATINGS[i].label, val: RATINGS[i].val, selected: RATINGS[i].val === st.rating_from });
            return pickOne('Рейтинг', items, st, function (a) {
                s2 = copyState(st);
                s2.rating_from = a.val;
                openState(s2, false);
            });
        }

        if (act === 'country') {
            return getCountries(function (list) {
                var l = [], k;
                for (k = 0; k < list.length; k++) l.push({ id: list[k].name, name: list[k].name });
                pickMany('Страна', l, st, 'country', false);
            }, function () { pickMany('Страна', [], st, 'country', false); });
        }

        if (act === 'reset') {
            s2 = copyState(st);
            for (i = 0; i < FKEYS.length; i++) s2[FKEYS[i]] = '';
            return openState(s2, false);
        }
    }

    function filterMenu(st) {
        getCollections(function (cols) {
            function build(gs) {
                var items = [], tab = tabOf(st.coll, cols);
                items.push({ title: 'Раздел', subtitle: tabTitle(tab), act: 'tab' });
                if (CAT_LABEL[tab]) items.push({ title: 'Подборка', subtitle: STD[st.coll] ? 'все' : collLabel(cols, st.coll), act: 'coll' });
                items.push({ title: 'Сортировка', subtitle: orderLabel(st), act: 'order' });
                items.push({ title: 'Жанры', subtitle: namesLabel(st.genre_inc, gs), act: 'genre_inc' });
                items.push({ title: 'Исключить жанры', subtitle: namesLabel(st.genre_exc, gs), act: 'genre_exc' });
                items.push({ title: 'Год выпуска', subtitle: yearLabel(st), act: 'year' });
                items.push({ title: 'Рейтинг', subtitle: st.rating_from ? 'от ' + st.rating_from : 'любой', act: 'rating' });
                items.push({ title: 'Страна', subtitle: countryLabel(st), act: 'country' });
                if (hasFilters(st)) items.push({ title: 'Сбросить фильтры', act: 'reset' });
                Lampa.Select.show({
                    title: 'Фильтры',
                    items: items,
                    onBack: backToContent,
                    onSelect: function (a) { setTimeout(function () { subMenu(a.act, st, cols, gs); }, 30); }
                });
            }
            getGenres(build, function () { build([]); });
        }, function (e) { noty(errText(e)); backToContent(); });
    }

    /* ------------------------------------------ Фильмы: общие хуки компонента */

    var LIVE = [];   // живые экземпляры (чтобы кнопка в шапке знала, чей фильтр открывать)
    var CUR = null;
    var HEAD_BTN = null;

    function liveFor(obj) {
        var i;
        if (!obj || !obj.activity) return null;
        for (i = 0; i < LIVE.length; i++) if (LIVE[i].activity === obj.activity) return LIVE[i];
        return null;
    }

    function syncHead(obj) {
        CUR = (obj && obj.component === COMP) ? liveFor(obj) : null;
        if (HEAD_BTN) { if (CUR) HEAD_BTN.css('display', ''); else HEAD_BTN.hide(); }
    }

    function register(comp) {
        var baseDestroy = comp.destroy;
        LIVE.push(comp);
        comp.destroy = function () {
            var i = LIVE.indexOf(comp);
            if (i > -1) LIVE.splice(i, 1);
            if (CUR === comp) syncHead(null);
            if (baseDestroy) baseDestroy.call(comp);
        };
    }

    // пустой экран с подсказкой (контроллер даёт пройти в меню, в шапку и открыть фильтры)
    function emptyScreen(comp, text) {
        var empty = new Lampa.Empty({ descr: text + '\nНажмите вправо — фильтры' });
        Lampa.Activity.all().forEach(function (a) {
            if (comp.activity === a.activity) {
                a.activity.render().find('.activity__body > div')[0].appendChild(empty.render(true));
            }
        });
        comp.start = function () {
            Lampa.Controller.add('content', {
                invisible: true,
                toggle: function () { Lampa.Controller.clear(); },
                left: function () { Lampa.Controller.toggle('menu'); },
                right: function () { comp.filter(); },
                enter: function () { comp.filter(); },
                up: function () { Lampa.Controller.toggle('head'); },
                back: function () { Lampa.Activity.backward(); }
            });
            Lampa.Controller.toggle('content');
        };
        comp.activity.loader(false);
        comp.activity.toggle();
    }

    /* ------------------------------------------------ Фильмы: ленты (главная) */

    // какие подборки показать лентами и какие подгружать по мере прокрутки
    function homePlan(tab, cols) {
        var by = { film: [], serial: [], animation: [] }, i, k, any, l, tails, rest = [];
        for (i = 0; i < cols.length; i++) {
            if (cols[i].kind === 'extended' && by[cols[i].category]) by[cols[i].category].push(cols[i]);
        }
        if (tab !== 'all') {
            l = by[tab] || [];
            return { first: l.slice(0, LINES_FIRST), rest: l.slice(LINES_FIRST) };
        }
        // «Все»: по одной ленте из каждой категории (быстрый первый экран), дальше по кругу
        tails = [by.film.slice(1), by.serial.slice(1), by.animation.slice(1)];
        for (k = 0; ; k++) {
            any = false;
            for (i = 0; i < tails.length; i++) if (tails[i][k]) { rest.push(tails[i][k]); any = true; }
            if (!any) break;
        }
        return { first: by.film.slice(0, 1).concat(by.serial.slice(0, 1), by.animation.slice(0, 1)), rest: rest };
    }

    function lineData(c, tab, films) {
        var title = c.title;
        if (!films.length) return null;
        if (tab === 'all' && c.category && CAT_LABEL[c.category]) title += ' · ' + CAT_LABEL[c.category];
        return { title: title, results: toCards(films), more: true, coll: c.id, card_events: CARD_EVENTS };
    }

    // ленты в хранилище: после перезапуска Лампы показываем прошлые сразу, а свежие подтягиваем в фоне
    var LS = null;
    var LS_LIFE = 259200000;   // старше 3 суток не показываем
    var lsTimer = null;

    function lsAll() {
        if (!LS) LS = pget('ttvrun_lines', 999999999999) || {};
        return LS;
    }

    function lsGet(id) {
        var e = lsAll()[id];
        return (e && new Date().getTime() - e.t < LS_LIFE) ? e : null;
    }

    function lsPut(id, films) {
        var slim = [], i, f;
        if (id === 'fav') return;
        for (i = 0; i < films.length; i++) {
            f = films[i];
            slim.push({ id: f.id, name: f.name, year: f.year, kp_rating: f.kp_rating, imdb_rating: f.imdb_rating, poster: f.poster });
        }
        lsAll()[id] = { t: new Date().getTime(), d: slim };
        clearTimeout(lsTimer);
        lsTimer = setTimeout(function () { pset('ttvrun_lines', LS); }, 800);
    }

    // грузим ленты параллельно, но отдаём по порядку по мере готовности (each) — первый экран не ждёт самую медленную.
    // cb вызывается, когда готовы все
    function loadLines(jobs, tab, cb, each) {
        var out = [], got = [], shown = [], left = jobs.length, fails = 0, t0 = new Date().getTime();
        var GRACE = 1200;   // дольше ждать отстающую ленту не будем: показываем те, что уже пришли
        if (!left) return cb([], 0);

        function flush() {
            var i, late = new Date().getTime() - t0 > GRACE, blocked = false;
            for (i = 0; i < jobs.length; i++) {
                if (shown[i]) continue;
                if (got[i]) {
                    if (!blocked || late) {
                        shown[i] = true;
                        if (out[i] && each) each(out[i]);
                    }
                } else blocked = true;
            }
        }

        function finish(idx, line, failed) {
            var lines, i;
            out[idx] = line;
            got[idx] = true;
            if (failed) fails++;
            flush();
            if (!--left) {
                lines = [];
                for (i = 0; i < out.length; i++) if (out[i]) lines.push(out[i]);
                cb(lines, fails);
            }
        }

        if (each) setTimeout(flush, GRACE + 50);

        jobs.forEach(function (c, idx) {
            var url = API_FILMS + '/api/films' + qs({ collection: c.id, limit: LINE });
            var st = c.id === 'fav' ? null : lsGet(c.id);

            if (st) {
                setTimeout(function () { finish(idx, lineData(c, tab, st.d), false); }, 0);
                if (new Date().getTime() - st.t > LINE_TTL) {
                    setTimeout(function () {
                        request(url, function (j) { lsPut(c.id, j.films || []); }, function () { }, { ttl: LINE_TTL });
                    }, 4000);
                }
                return;
            }
            request(url, function (j) {
                lsPut(c.id, j.films || []);
                finish(idx, lineData(c, tab, j.films || []), false);
            }, function () {
                finish(idx, null, true);
            }, { ttl: c.id === 'fav' ? 0 : LINE_TTL });
        });
    }

    // тихо запрашиваем ленты наперёд (в общей очереди, после первого экрана); результат кладём в хранилище
    function prefetchLines(jobs) {
        var i;
        function one(c) {
            if (c.id === 'fav' || lsGet(c.id)) return;
            request(API_FILMS + '/api/films' + qs({ collection: c.id, limit: LINE }), function (j) {
                lsPut(c.id, j.films || []);
            }, function () { }, { ttl: LINE_TTL });
        }
        for (i = 0; i < jobs.length && i < PREFETCH; i++) one(jobs[i]);
    }

    function FilmsLines(object, st) {
        var comp = new Lampa.InteractionMain(object);
        var tab = st.coll;
        var queue = [];
        var dead = false;
        var origDestroy = comp.destroy;

        comp.destroy = function () {
            dead = true;
            return origDestroy ? origDestroy.apply(this, arguments) : undefined;
        };

        // как в Лампе: после первого экрана ленты ниже догружаются сами, в фоне, не дожидаясь прокрутки.
        // Одна волна на BG_LINES лент: каждая появляется, как только пришла; дальше работает подгрузка по прокрутке
        function background() {
            var jobs;
            if (dead || !queue.length) return;
            if (typeof comp.append !== 'function') { comp.next = loadMore; return; }
            jobs = queue.splice(0, BG_LINES);
            loadLines(jobs, tab, function () {
                if (!dead && queue.length) comp.next = loadMore;
            }, function (line) {
                if (dead) return;
                try { comp.append(line); } catch (e) { /* ok */ }
            });
        }

        function loadMore(ok, fail) {
            var jobs;
            if (!queue.length) { comp.next = null; return fail(); }
            jobs = queue.splice(0, LINES_STEP);
            loadLines(jobs, tab, function (lines) {
                if (!lines.length) return loadMore(ok, fail);
                ok(lines);
            });
        }

        comp.create = function () {
            var self = this;
            var built = false, buffer = [];
            this.activity.loader(true);
            getCollections(function (cols) {
                var plan = homePlan(tab, cols);
                var jobs = [];
                var canAppend = typeof comp.append === 'function';
                if (tab === 'all' && findCol(cols, 'fav')) jobs.push({ id: 'fav', title: 'Избранное' });
                jobs = jobs.concat(plan.first);

                // первая готовая лента сразу строит экран, остальные дорисовываются по мере прихода
                function each(line) {
                    if (!canAppend) { buffer.push(line); return; }
                    if (!built) {
                        built = true;
                        self.build([line]);
                    } else {
                        try { comp.append(line); } catch (e) { /* ok */ }
                    }
                }

                loadLines(jobs, tab, function (lines, fails) {
                    if (!canAppend) {
                        if (lines.length) { built = true; self.build(lines); }
                    }
                    if (!built) {
                        return self.empty(fails ? errText({ code: 'network_error' }) : 'Ничего не найдено');
                    }
                    queue = plan.rest;
                    background();
                }, each);
                prefetchLines(plan.rest);
            }, function (e) { self.empty(errText(e)); });
            return this.render();
        };

        comp.empty = function (text) {
            emptyScreen(this, typeof text === 'string' ? text : 'Ничего не найдено');
        };

        // «Ещё» в ленте -> вся подборка сеткой
        comp.onMore = function (data) {
            var s2 = fstate({ coll: data.coll });
            openState(s2, true);
        };

        comp.filter = function () { filterMenu(st); };

        register(comp);
        return comp;
    }

    /* ------------------------------------------------ Фильмы: сетка (всё/подборка/фильтр) */

    function FilmsGrid(object, st) {
        var comp = new Lampa.InteractionCategory(object);
        function page(obj, ok, fail) {
            var p = apiParams(st);
            p.limit = PAGE;
            p.skip = ((obj.page || 1) - 1) * PAGE;
            request(API_FILMS + '/api/films' + qs(p), function (j) {
                var total = j.total || 0;
                ok({ results: toCards(j.films || []), total_pages: Math.max(1, Math.ceil(total / PAGE)) });
            }, fail, { ttl: (st.order === 'random' || st.coll === 'fav') ? 0 : PAGE_TTL });
        }

        comp.create = function () {
            var self = this;
            this.activity.loader(true);
            page(object, function (data) {
                if (!data.results.length) return self.empty();
                self.build(data);
            }, function (e) { self.empty(errText(e)); });
            return this.render();
        };

        comp.empty = function (text) {
            emptyScreen(this, typeof text === 'string' ? text : 'Ничего не найдено по выбранным фильтрам');
        };

        comp.nextPageReuest = function (obj, resolve, reject) {
            page(obj, resolve, reject);
        };

        comp.cardRender = function (obj, element, card) {
            card.onEnter = CARD_EVENTS.onEnter.bind(null, null, element);
            card.onMenu = CARD_EVENTS.onMenu.bind(null, null, element);
            try { if (element && element.ttv_film && card.render) bindFilm(card.render(), element.ttv_film); } catch (e) { /* ok */ }
        };

        comp.filter = function () { filterMenu(st); };
        comp.onRight = comp.filter;

        register(comp);
        return comp;
    }

    // одна точка входа: чистая вкладка -> ленты, иначе -> сетка
    function FilmsEntry(object) {
        var st = fstate(object);
        return isLinesState(st) ? FilmsLines(object, st) : FilmsGrid(object, st);
    }

    /* ------------------------------------------- кнопка фильтров в шапке Лампы */

    function addHeadFilter() {
        var anchor;
        if ($('.ttv-head-filter').length) return;
        HEAD_BTN = $('<div class="head__action selector ttv-head-filter">' +
            '<svg height="36" viewBox="0 0 38 36" fill="none" xmlns="http://www.w3.org/2000/svg">' +
            '<rect x="1.5" y="1.5" width="35" height="33" rx="1.5" stroke="currentColor" stroke-width="3"></rect>' +
            '<rect x="7" y="8" width="24" height="3" rx="1.5" fill="currentColor"></rect>' +
            '<rect x="7" y="16" width="24" height="3" rx="1.5" fill="currentColor"></rect>' +
            '<rect x="7" y="25" width="24" height="3" rx="1.5" fill="currentColor"></rect>' +
            '<circle cx="13.5" cy="17.5" r="3.5" fill="currentColor"></circle>' +
            '<circle cx="23.5" cy="26.5" r="3.5" fill="currentColor"></circle>' +
            '<circle cx="21.5" cy="9.5" r="3.5" fill="currentColor"></circle>' +
            '</svg></div>');
        HEAD_BTN.hide().on('hover:enter', function () { if (CUR && CUR.filter) CUR.filter(); });

        anchor = $('.head .open--search').eq(0);
        if (anchor.length) anchor.after(HEAD_BTN);
        else $('.head .head__actions').eq(0).prepend(HEAD_BTN);

        Lampa.Listener.follow('activity', function (e) {
            if (e.type === 'start') syncHead(e.object);
            else if (e.type === 'destroy' && CUR && e.object && CUR.activity === e.object.activity) syncHead(null);
        });
        // если Лампа при запуске сразу открыла наш раздел
        setTimeout(function () {
            try { syncHead(Lampa.Activity.active()); } catch (e) { /* ok */ }
        }, 800);
    }

    // ТВ: «вправо» на самой правой карточке (в ленте или в сетке) открывает панель фильтров.
    // Ловим клавишу в фазе перехвата, поэтому не зависим от внутренностей контроллеров Лампы
    function addEdgeFilter() {
        if (window.ttvrun_edge_filter) return;
        window.ttvrun_edge_filter = true;
        window.addEventListener('keydown', function (e) {
            var c, n;
            if ((e.keyCode || e.which) !== 39 || e.repeat) return;
            if (!CUR || !CUR.filter || !rightFilterOn()) return;
            try {
                c = Lampa.Controller.enabled();
                n = c && c.name;
                if (n !== 'items_line' && n !== 'content') return;
                if (Navigator.canmove('right')) return;
            } catch (err) { return; }
            e.preventDefault();
            e.stopPropagation();
            if (e.stopImmediatePropagation) e.stopImmediatePropagation();
            CUR.filter();
        }, true);
    }

    /* ---------------------------------------------------------------- поиск */

    // Вкладка «Торрент-ТВ» в общем поиске Лампы. Как на сайте: один запрос — три списка
    // (фильмы и сериалы, телеканалы, передачи и записи), каждый отдельной лентой.
    var SEARCH_N = 24;
    var SEARCH_TTL = 120000;
    var PROG_MAX = 48;        // сколько передач показывать под каналами при поиске в «Торрент-ТВ»
    var REC_SHOW = 24;        // сколько передач показывать в общем поиске Лампы (остальное — по «Ещё»)
    var searchSeq = 0;

    function wrapText(str, n, max) {
        var w = String(str || '').split(/\s+/), out = [], cur = '', i, more = false;
        for (i = 0; i < w.length; i++) {
            if (!w[i]) continue;
            if (w[i].length > n) w[i] = w[i].substr(0, n - 1) + '\u2026';
            if (cur && (cur + ' ' + w[i]).length > n) {
                out.push(cur);
                cur = w[i];
                if (out.length >= max) { more = true; cur = ''; break; }
            } else cur = cur ? cur + ' ' + w[i] : w[i];
        }
        if (cur && out.length < max) out.push(cur);
        if (more && out.length) out[out.length - 1] = out[out.length - 1].replace(/\s*\u2026?$/, '') + '\u2026';
        return out;
    }

    // у записей и каналов без логотипа нет картинки — рисуем постер сами (SVG, без запросов в сеть)
    function textPoster(big, small, name, badge, bcolor) {
        var lines = wrapText(name, 15, 4), svg, i, y = 190;
        svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300" viewBox="0 0 200 300">' +
            '<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#323847"/>' +
            '<stop offset="1" stop-color="#171a21"/></linearGradient></defs>' +
            '<rect width="200" height="300" fill="url(#g)"/>' +
            '<text x="16" y="58" fill="#ffffff" font-family="sans-serif" font-size="30" font-weight="bold">' + esc(big) + '</text>' +
            '<text x="16" y="84" fill="#ffffff" fill-opacity="0.65" font-family="sans-serif" font-size="15">' + esc(small) + '</text>' +
            '<rect x="16" y="150" width="40" height="3" fill="#e8453c"/>';
        for (i = 0; i < lines.length; i++, y += 24) {
            svg += '<text x="16" y="' + y + '" fill="#ffffff" fill-opacity="0.9" font-family="sans-serif" font-size="18">' + esc(lines[i]) + '</text>';
        }
        if (badge) {
            svg += '<rect x="16" y="268" width="' + (badge.length * 9 + 14) + '" height="20" rx="3" fill="' + (bcolor || '#6b7280') + '"/>' +
                '<text x="23" y="283" fill="#ffffff" font-family="sans-serif" font-size="12" font-weight="bold">' + esc(badge) + '</text>';
        }
        svg += '</svg>';
        return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    }

    function chanCard(ch) {
        var p = ch.logo ? ch.logo + (ch.logo_tone === 'dark' ? '#dk' : '') : textPoster('ТВ', '', ch.name);
        return {
            id: 'ttvc' + ch.id,
            title: ch.name,
            original_title: 'ttvc:' + ch.id,
            release_date: '',
            vote_average: 0,
            poster: p,
            img: p,
            background_image: p,
            ttv_ch: ch
        };
    }

    /* ------------------------------------------------ передачи и записи */

    // Состояние передачи относительно «сейчас»:
    // live — идёт в эфире, rec — есть запись в архиве, soon — ещё не началась,
    // past — уже прошла, а записи нет (посмотреть можно только сам канал в эфире)
    function recState(r, now) {
        if (r.time_begin <= now && r.etime > now) return 'live';
        if (r.record_id > 0 && r.etime <= now) return 'rec';
        if (r.time_begin > now) return 'soon';
        return 'past';
    }

    var REC_TAG = { live: 'В ЭФИРЕ', rec: 'ЗАПИСЬ', soon: 'СКОРО', past: 'ПРОШЛА' };
    var REC_COLOR = { live: '#e8453c', rec: '#2f8f5b', soon: '#3b6fd4', past: '#6b7280' };

    function recChannel(r) {
        return { id: r.channel_id, name: r.channel_name, epg_id: r.system_id };
    }

    // сначала идущие сейчас, потом ближайшие, дальше записи (по времени, от старых к новым);
    // дубли и прошедшие передачи без записи убираем
    function sortRecs(list) {
        var now = nowSec(), seen = {}, out = [], i, k, rank = { live: 0, soon: 1, rec: 2, past: 2 };
        for (i = 0; i < list.length; i++) {
            k = list[i].channel_id + '|' + list[i].time_begin;
            if (seen[k]) continue;
            if (recState(list[i], now) === 'past') continue;     // прошла и записи нет — смотреть нечего
            seen[k] = 1;
            out.push(list[i]);
        }
        out.sort(function (a, b) {
            var ra = rank[recState(a, now)], rb = rank[recState(b, now)], d;
            if (ra !== rb) return ra - rb;
            return a.time_begin - b.time_begin;
        });
        return out;
    }

    var EPGQ = {};
    var EPG_PAGE = 24;      // размер страницы как у сайта

    // Поиск по телепрограмме. Сервер отдаёт передачи по возрастанию времени, а в базе около недели
    // прошлого: первая страница — это одни старые передачи (часто без записи, особенно у платных и
    // «взрослых» каналов). Поэтому находим страницы, где проходит «сейчас» (быстрым поиском по
    // времени, несколько запросов) и берём их вместе с первой. cb(list) или cb(null, ошибка)
    function epgSearch(q, cb) {
        var key = q.toLowerCase(), hit = EPGQ[key], pages = {}, lastPage = 0, fatal = null, iter = 0, now = 0;

        if (hit && new Date().getTime() - hit.t < SEARCH_TTL) {
            setTimeout(function () { cb(hit.list, null); }, 0);
            return;
        }

        function get(n, ok) {
            if (pages[n]) return ok(pages[n]);
            if (lastPage && n > lastPage) { pages[n] = []; return ok(pages[n]); }
            request(API_TV + '/api/epg/search' + qs({ q: q, page: n, page_size: EPG_PAGE }), function (j) {
                var a = j.results || [];
                pages[n] = a;
                if (a.length < EPG_PAGE) lastPage = a.length ? n : n - 1;
                ok(a);
            }, function (e) {
                if (n === 1) fatal = e;
                pages[n] = [];
                ok(pages[n]);
            }, { ttl: SEARCH_TTL, hi: true });
        }

        function fetchSet(nums, next) {
            var uniq = [], seen = {}, left, i;
            for (i = 0; i < nums.length; i++) {
                if (nums[i] < 1 || seen[nums[i]]) continue;
                seen[nums[i]] = 1;
                uniq.push(nums[i]);
            }
            left = uniq.length;
            if (!left) return next();
            for (i = 0; i < uniq.length; i++) get(uniq[i], function () { if (!--left) next(); });
        }

        function finishWith(nums) {
            fetchSet(nums, function () {
                var all = [], i, j, a, list;
                for (i = 0; i < nums.length; i++) {
                    a = pages[nums[i]] || [];
                    for (j = 0; j < a.length; j++) all.push(a[j]);
                }
                list = sortRecs(all);
                EPGQ[key] = { t: new Date().getTime(), list: list };
                cb(list, null);
            });
        }

        function lastT(n) { var a = pages[n]; return a && a.length ? a[a.length - 1].time_begin : 0; }
        function firstT(n) { var a = pages[n]; return a && a.length ? a[0].time_begin : 0; }

        // lo — последняя страница, целиком «до сейчас»; hi — первая, где есть передачи «с сейчас и позже» (0 — пока не знаем)
        function seek(lo, hi) {
            var per, n, tLo = lastT(lo), tHi;
            iter++;
            if (!hi && lastPage) hi = lastPage + 1;
            if ((hi && hi - lo <= 1) || iter > 12) return finishWith([1, hi - 1, hi, hi + 1]);

            per = (tLo - firstT(1)) / lo;
            if (!(per > 0)) per = 3600;
            tHi = hi ? lastT(hi) : 0;

            if (!hi) n = lo + Math.max(1, Math.ceil((now - tLo) / per));
            else if (tHi > tLo && iter <= 4) n = lo + Math.ceil((now - tLo) / (tHi - tLo) * (hi - lo));
            else if (!tHi && iter <= 3) n = lo + Math.max(1, Math.ceil((now - tLo) / per));
            else n = lo + Math.floor((hi - lo) / 2);
            if (!hi) n = Math.min(n, lo * 8);
            if (n <= lo) n = lo + 1;
            if (hi && n >= hi) n = hi - 1;
            if (n <= lo) n = lo + 1;

            get(n, function (a) {
                if (!a.length || lastT(n) >= now) seek(lo, n);
                else seek(n, hi);
            });
        }

        syncTime(function () {
            now = nowSec();
            get(1, function (a) {
                var i;
                if (fatal) return cb(null, fatal);
                if (a.length < EPG_PAGE) return finishWith([1]);
                for (i = 1; i < a.length; i++) if (a[i].time_begin < a[i - 1].time_begin) return finishWith([1, 2]);   // порядок не по времени
                if (lastT(1) >= now) return finishWith([1, 2]);
                seek(1, 0);
            });
        });
    }

    // нажатие на передачу: в эфире — смотрим, есть запись — смотрим запись, иначе предлагаем канал или программу
    function openRec(r) {
        var st = recState(r, nowSec()), ch = recChannel(r);
        if (st === 'live') return playChannels([ch], 0);
        if (st === 'rec') return playRecord(r);
        selectList(ptitle(r.name) + ' \u00b7 ' + fmtHM(r.time_begin), [
            { title: 'Смотреть канал в эфире', subtitle: r.channel_name, act: 'live' },
            { title: 'Телепрограмма канала', subtitle: r.channel_name, act: 'epg' }
        ], function (a) {
            try { Lampa.Select.close(); } catch (e) { /* ok */ }
            if (a.act === 'live') playChannels([ch], 0);
            else Lampa.Activity.push({ url: '', title: 'Телепрограмма', component: 'ttvrun_epg', page: 1, channel: ch });
        });
    }

    function recCard(r, now) {
        var st = recState(r, now);
        var p = textPoster(st === 'live' ? 'Сейчас' : fmtHM(r.time_begin),
            st === 'live' ? fmtHM(r.time_begin) + ' \u2013 ' + fmtHM(r.etime) : dayLabel(r.time_begin),
            r.channel_name, REC_TAG[st], REC_COLOR[st]);
        return {
            id: 'ttvr' + r.record_id + '_' + r.channel_id + '_' + r.time_begin,
            title: ptitle(r.name),
            original_title: 'ttvr:' + r.record_id,
            release_date: '',
            vote_average: 0,
            poster: p,
            img: p,
            background_image: p,
            ttv_rec: r
        };
    }

    // показываем найденные передачи: идут сейчас, скоро будут или есть запись (в том числе с «взрослых» каналов)
    function recCards(list) {
        var out = [], now = nowSec(), i;
        for (i = 0; i < list.length; i++) out.push(recCard(list[i], now));
        return out;
    }

    function chanCards(list) {
        var out = [], i;
        for (i = 0; i < list.length; i++) out.push(chanCard(list[i]));
        return out;
    }

    // запись из архива: ключ доступа берём из адреса потока канала (как делает плеер сайта)
    function playRecord(r) {
        var now = nowSec();
        var ch = { id: r.channel_id, name: r.channel_name, epg_id: r.system_id };
        if (r.time_begin <= now && r.etime > now) return playChannels([ch], 0);
        noty('Загрузка…');
        getStream(ch, function (url) {
            var m = /\/([0-9a-f]{32,64})\/playlist\.m3u8/.exec(url), u;
            if (!m) return noty('Не удалось получить ключ архива');
            u = 'https://tapitv.com/archive.m3u8' + qs({ channel_id: r.system_id, btime: r.time_begin, etime: r.etime, token: m[1] });
            Lampa.Player.play({ url: u, title: ptitle(r.name) + ' \u00b7 ' + r.channel_name });
        }, function (e) { noty(errText(e)); });
    }

    function pickCard(d) {
        if (!d) return;
        if (d.ttv_film) openFilm(d.ttv_film);
        else if (d.ttv_ch) playChannels([d.ttv_ch], 0);
        else if (d.ttv_rec) openRec(d.ttv_rec);
    }

    function runSearch(q, done) {
        var my = ++searchSeq, left = 3, fails = 0, lastErr = null;
        var res = { f: [], c: [], ct: 0, r: [] };

        function fin() {
            var out = [], cc, rc, fc;
            if (--left) return;
            if (my !== searchSeq) return;     // уже ищут другое слово
            if (fails === 3) noty(errText(lastErr));
            fc = toCards(res.f);
            cc = chanCards(res.c);
            var hot = [], rest = [], hc, k, st;
            for (k = 0; k < res.r.length; k++) {
                st = recState(res.r[k], nowSec());
                if (st === 'live' || st === 'soon') hot.push(res.r[k]); else rest.push(res.r[k]);
            }
            hc = recCards(hot.slice(0, REC_SHOW));
            rc = recCards(rest.slice(0, REC_SHOW));
            if (fc.length) out.push({ title: 'Фильмы и сериалы', results: fc, more: res.f.length >= SEARCH_N, ttv_kind: 'films', ttv_q: q, card_events: CARD_EVENTS });
            if (cc.length) out.push({ title: 'Телеканалы', results: cc, more: res.ct > res.c.length, ttv_kind: 'chan', ttv_q: q });
            if (hc.length) out.push({ title: 'Сейчас в эфире и скоро', results: hc, more: hot.length > hc.length, ttv_kind: 'epg', ttv_q: q });
            if (rc.length) out.push({ title: 'Передачи и записи', results: rc, more: rest.length > rc.length, ttv_kind: 'epg', ttv_q: q });
            done(out);
        }

        function bad(e) { fails++; lastErr = e; fin(); }

        request(API_TV + '/api/films/search' + qs({ q: q, page: 1, page_size: SEARCH_N }),
            function (j) { res.f = j.films || []; fin(); }, bad, { ttl: SEARCH_TTL, hi: true });
        request(API_TV + '/api/channels' + qs({ search: q, limit: SEARCH_N }),
            function (j) { res.c = j.channels || []; res.ct = j.total || 0; fin(); }, bad, { ttl: SEARCH_TTL, hi: true });
        epgSearch(q, function (list, err) {
            if (err) return bad(err);
            res.r = list || [];
            fin();
        });
    }

    // «Ещё» из результатов поиска: полный список фильмов или записей сеткой
    function SearchGrid(object) {
        var comp = new Lampa.InteractionCategory(object);
        var SIZE = 48;

        function page(obj, ok, fail) {
            var pg = obj.page || 1;
            if (object.kind === 'epg') {
                if (pg > 1) return ok({ results: [], total_pages: 1 });
                epgSearch(object.q, function (l, err) {
                    if (err) return fail(err);
                    ok({ results: recCards(l || []), total_pages: 1 });
                });
            } else {
                request(API_TV + '/api/films/search' + qs({ q: object.q, page: pg, page_size: SIZE }), function (j) {
                    var l = j.films || [];
                    ok({ results: toCards(l), total_pages: l.length >= SIZE ? pg + 1 : pg });
                }, fail, { ttl: PAGE_TTL, hi: true });
            }
        }

        comp.create = function () {
            var self = this;
            this.activity.loader(true);
            page(object, function (data) {
                if (!data.results.length) return self.empty();
                self.build(data);
            }, function (e) { noty(errText(e)); self.empty(); });
            return this.render();
        };

        comp.nextPageReuest = function (obj, resolve, reject) { page(obj, resolve, reject); };

        comp.cardRender = function (obj, element, card) {
            card.onEnter = function () { pickCard(element); };
            card.onMenu = function () { };
        };

        return comp;
    }

    function addSearch() {
        if (!Lampa.Search || typeof Lampa.Search.addSource !== 'function') return;
        addStyle();
        Lampa.Search.addSource({
            title: 'Торрент-ТВ',
            search: function (params, oncomplete) {
                var q = '';
                try { q = decodeURIComponent(params.query || ''); } catch (e) { q = String(params.query || ''); }
                q = trim(q);
                if (q.length < 2) return oncomplete([]);
                runSearch(q, oncomplete);
            },
            onCancel: function () { searchSeq++; },
            onSelect: function (p, close) {
                var d = p.item_data || p.element;
                close();
                setTimeout(function () { pickCard(d); }, 60);
            },
            onMore: function (p, close) {
                var d = p.data || {}, q = d.ttv_q || p.query || '';
                close();
                setTimeout(function () {
                    if (d.ttv_kind === 'chan') {
                        Lampa.Activity.push({ url: '', title: 'Телеканалы: ' + q, component: 'ttvrun_tv', page: 1, q: q });
                    } else {
                        Lampa.Activity.push({
                            url: '', title: (d.ttv_kind === 'epg' ? 'Передачи: ' : 'Фильмы: ') + q,
                            component: 'ttvrun_search', page: 1, kind: d.ttv_kind, q: q
                        });
                    }
                }, 60);
            },
            params: { lazy: true, align_left: true, card_events: { onMenu: function () { } } }
        });
    }

    /* ------------------------------------------------------ меню/настройки */

    function addMenu() {
        function item(action, text, icon, component, title) {
            if ($('.menu [data-action="' + action + '"]').length) return;
            var li = $('<li class="menu__item selector" data-action="' + action + '">' +
                '<div class="menu__ico">' + icon + '</div><div class="menu__text">' + text + '</div></li>');
            li.on('hover:enter', function () {
                Lampa.Activity.push({ url: '', title: title, component: component, page: 1 });
            });
            $('.menu .menu__list').eq(0).append(li);
        }
        item('ttvrun_tv', 'Торрент-ТВ', ICON_TV, 'ttvrun_tv', 'Торрент-ТВ');
        item('ttvrun_films', 'Торрент-Фильмы', ICON_FILM, 'ttvrun_films', 'Торрент-Фильмы');
    }

    /* ---------------------------------------------- вход через воркер */

    var LOGIN_ITEM = null;
    var EMAIL_ITEM = null;

    function workerBase() {
        return { origin: WORKER };
    }

    // POST уходит как text/plain — простой запрос без CORS preflight (старые Chromium на ТВ)
    function workerCall(method, path, body, cb) {
        var w = workerBase();
        if (!w) return cb({ success: false, error: 'no_proxy' });
        var x = new XMLHttpRequest();
        x.open(method, w.origin + path, true);
        x.timeout = 40000;
        if (body) x.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
        x.onload = function () {
            var j = null;
            try { j = JSON.parse(x.responseText); } catch (e) { j = null; }
            cb(j || { success: false, error: 'invalid_response' });
        };
        x.onerror = function () { cb({ success: false, error: 'network_error' }); };
        x.ontimeout = function () { cb({ success: false, error: 'timeout' }); };
        x.send(body ? JSON.stringify(body) : null);
    }

    function setLoginStatus(text) {
        if (LOGIN_ITEM) LOGIN_ITEM.find('.settings-param__descr').text(text);
    }

    function refreshLoginStatus() {
        setLoginStatus('Проверяю…');
        workerCall('GET', '/status', null, function (j) {
            if (j && j.success && j.authenticated) {
                setLoginStatus('Вход выполнен (id ' + j.user_id + (j.vip ? ', VIP' : '') + ')');
            } else if (j && j.success) {
                setLoginStatus('Не выполнен');
            } else {
                setLoginStatus('Воркер недоступен: ' + errText({ code: j && j.error }));
            }
        });
    }

    function resetCaches() {
        catsCache = null;
        collCache = null;
        genreCache = null;
        countryCache = null;
        EPG.d = null;
        EPG.t = 0;
        SCHED = {};
        STREAM = {};
        INFO = {};
        AUTH = {};
        GUIDE = {};
        CACHE = {};
        CACHE_N = 0;
        LS = null;
        pdel('ttvrun_lines');
        pdel('ttvrun_c_coll');
        pdel('ttvrun_c_genre');
        pdel('ttvrun_c_country');
    }

    function savedEmail() { return trim(Lampa.Storage.get('ttvrun_email', '')); }

    function showEmail() {
        if (EMAIL_ITEM) EMAIL_ITEM.find('.settings-param__descr').text(savedEmail() || 'Не указана');
    }

    // пункт 1: только почта (хранится в Лампе — это не секрет; при повторном входе вводить только пароль)
    function emailFlow() {
        Lampa.Input.edit({ free: true, title: 'Почта аккаунта ttvrun.one', nosave: true, value: savedEmail() }, function (email) {
            Lampa.Storage.set('ttvrun_email', trim(email));
            showEmail();
        });
    }

    // пункт 2: только пароль; после ввода сразу вход.
    // Введённый пароль помнится до первого успешного входа (чтобы при ошибке не вводить заново),
    // после успешного входа стирается из Лампы — дальше им владеет только воркер.
    var PASS_DRAFT = '';

    function passFlow() {
        var email = savedEmail();
        if (!workerBase()) return Lampa.Noty.show(errText({ code: 'no_proxy' }));
        if (!email) return Lampa.Noty.show('Сначала укажи почту');
        if (!PASS_DRAFT) PASS_DRAFT = String(Lampa.Storage.get('ttvrun_pass_draft', '') || '');
        Lampa.Input.edit({ free: true, title: 'Пароль', nosave: true, value: PASS_DRAFT }, function (pass) {
            if (!pass) return;
            PASS_DRAFT = pass;
            Lampa.Storage.set('ttvrun_pass_draft', pass);
            Lampa.Noty.show('Вход…');
            setLoginStatus('Вхожу…');
            workerCall('POST', '/login', { email: email, password: pass }, function (j) {
                if (j && j.success) {
                    PASS_DRAFT = '';
                    Lampa.Storage.set('ttvrun_pass_draft', '');
                    resetCaches();
                    Lampa.Noty.show('Вход выполнен' + (j.persisted ? '' : ' (у воркера нет KV — после его перезапуска войди снова)'));
                } else {
                    var code = j && j.error;
                    Lampa.Noty.show(code === 'login_failed' && j.detail
                        ? 'Не удалось войти: ' + String(j.detail).replace(/^login:/, '')
                        : errText({ code: code }) + (j && j.detail ? ' [' + String(j.detail) + ']' : ''));
                }
                refreshLoginStatus();
            });
        });
    }

    function logoutFlow() {
        if (!workerBase()) return Lampa.Noty.show(errText({ code: 'no_proxy' }));
        workerCall('POST', '/logout', {}, function (j) {
            if (j && j.success) {
                resetCaches();
                Lampa.Noty.show('Вы вышли из аккаунта');
            } else {
                Lampa.Noty.show(errText({ code: j && j.error }));
            }
            refreshLoginStatus();
        });
    }

    function addSettings() {
        if (!Lampa.SettingsApi) return;
        Lampa.SettingsApi.addComponent({ component: 'ttvrun', name: 'Торрент-ТВ', icon: ICON_TV });
        Lampa.SettingsApi.addParam({
            component: 'ttvrun',
            param: { name: 'ttvrun_email', type: 'button' },
            field: { name: 'Почта', description: 'Не указана' },
            onChange: emailFlow,
            onRender: function (item) { EMAIL_ITEM = item; showEmail(); }
        });
        Lampa.SettingsApi.addParam({
            component: 'ttvrun',
            param: { name: 'ttvrun_login', type: 'button' },
            field: { name: 'Пароль (войти в аккаунт)', description: 'Проверяю… (версия ' + VERSION + ')' },
            onChange: passFlow,
            onRender: function (item) { LOGIN_ITEM = item; refreshLoginStatus(); }
        });
        Lampa.SettingsApi.addParam({
            component: 'ttvrun',
            param: { name: 'ttvrun_logout', type: 'button' },
            field: { name: 'Выйти из аккаунта', description: 'Воркер забудет сессию и пароль' },
            onChange: logoutFlow
        });
    }

    function start() {
        Lampa.Component.add('ttvrun_tv', ChannelsComponent);
        Lampa.Component.add('ttvrun_epg', EpgComponent);
        Lampa.Component.add(COMP, FilmsEntry);
        Lampa.Component.add('ttvrun_search', SearchGrid);
        addSettings();
        addSearch();
        addMenu();
        addHeadFilter();
        addEdgeFilter();
        addTouchLong();
        addFavMarks();
    }

    if (window.appready) start();
    else {
        Lampa.Listener.follow('app', function (e) {
            if (e.type === 'ready') start();
        });
    }
})();
