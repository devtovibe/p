/*
 * viks.js — Viks ТВ (viks.tv) для Lampa. Интерфейс, телепрограмма, плеер и кнопка «Info» — из ttvrun.js,
 * слой данных заменён: всё читается прямо из плагина (Lampa.Reguest().native с заголовками), без воркера.
 * Ссылка на поток собирается так же, как это делает плеер сайта. ES5 (Chromium 38).
 */
(function () {
    'use strict';

    if (window.viks_plugin_loaded) return;
    window.viks_plugin_loaded = true;

    var VERSION = '2.0.1';
    var BASE = 'https://viks.tv';
    var HDR = { 'Referer': BASE + '/', 'Origin': BASE };
    var FAV_KEY = 'viks_favs';

    // константы плеера сайта (конфиг Playerjs): мусорные вставки в file и их разделитель
    var BK = ['556GG', 'D4FG5F', 'R4RGR3V', '3SFVFF1O', '2TF5D8X2NQ'];
    var SEP = 'F';
    var FPV = { v1: 'kodk', v2: 'kos', v3: 'tims', v4: 'time', v5: 'kan' };

    var NOTIFY = true;
    function noty(t) { if (NOTIFY) { try { Lampa.Noty.show(t); } catch (e) { /* ok */ } } }

    var CATS = [
        { id: '/luchshie_kanaly', name: 'Популярные' },
        { id: '/razvlekatelnyye_kanaly', name: 'Развлекательные' },
        { id: '/tv_muzykalnye_kanaly', name: 'Музыкальные' },
        { id: '/kanal_filmov_serialov_online', name: 'Фильмы/Сериалы' },
        { id: '/tv_detskie_kanaly', name: 'Детские' },
        { id: '/obrazovatelnye_kanaly_online', name: 'Образовательные' },
        { id: '/tv_novostnye_kanaly', name: 'Новостные' },
        { id: '/sportivnye_kanaly', name: 'Спортивные' },
        { id: '/futbolnye_kanaly', name: 'Футбольные' },
        { id: '/tv_sputnikovye_kanaly', name: 'Спутниковые' },
        { id: '/tv_hd_kanaly', name: 'HD каналы' },
        { id: '/mobilne_tv', name: 'Мобильное ТВ' },
        { id: '/tv_russkie_kanaly', name: 'Русское ТВ' },
        { id: '/tv_ukrain_kanaly', name: 'Украинское ТВ' },
        { id: '/tv_belorusskiye_kanaly', name: 'Белорусское ТВ' },
        { id: '/tv_angliskie_kanaly', name: 'Английское ТВ' }
    ];

    /* ---------------------------------------------------------------- utils */

    function pad(n) { return n < 10 ? '0' + n : '' + n; }
    function trim(s) { return String(s === undefined || s === null ? '' : s).replace(/^\s+|\s+$/g, ''); }
    function absUrl(u) {
        if (!u) return '';
        if (/^https?:/i.test(u)) return u;
        return BASE + (u.charAt(0) === '/' ? '' : '/') + u;
    }

    var ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", laquo: '«', raquo: '»', ndash: '–', mdash: '—', hellip: '…' };
    function decEnt(s) {
        return String(s).replace(/&#(\d+);/g, function (m, n) { return String.fromCharCode(parseInt(n, 10)); })
            .replace(/&#x([0-9a-f]+);/ig, function (m, n) { return String.fromCharCode(parseInt(n, 16)); })
            .replace(/&([a-z]+);/ig, function (m, n) { return ENT[n.toLowerCase()] !== undefined ? ENT[n.toLowerCase()] : m; });
    }

    // сайт подмешивает в названия латинские буквы-двойники: в слове с кириллицей меняем их обратно
    var LAT = { a: 'а', c: 'с', e: 'е', o: 'о', p: 'р', x: 'х', y: 'у', k: 'к', m: 'м', t: 'т', h: 'н', A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', K: 'К', M: 'М', O: 'О', P: 'Р', T: 'Т', X: 'Х', Y: 'У' };
    function fixMix(s) {
        return s.replace(/[A-Za-z\u0400-\u04FF]+/g, function (w) {
            if (!/[\u0400-\u04FF]/.test(w) || !/[A-Za-z]/.test(w)) return w;
            return w.replace(/[A-Za-z]/g, function (ch) { return LAT[ch] || ch; });
        });
    }
    function cleanText(s) {
        return trim(fixMix(decEnt(String(s).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ')).replace(/\s+/g, ' ')));
    }

    function errText(e) {
        var c = e && e.code;
        var map = {
            network_error: 'Нет связи с viks.tv (сеть или CORS)',
            timeout: 'Сайт не отвечает (таймаут)',
            decode_error: 'Не удалось собрать ссылку на поток: сайт мог поменять плеер',
            empty_list: 'Список каналов пуст'
        };
        return map[c] || ('Ошибка: ' + (c || 'неизвестно'));
    }

    // часовой пояс телепрограммы сайта (по умолчанию Москва)
    function siteTz() {
        var h = parseInt(Lampa.Storage.get('viks_tz', '3'), 10);
        return (isNaN(h) ? 3 : h) * 3600;
    }

    /* -------------------------------------------------------------- network */

    function fetchText(url, ok, fail) {
        var finished = false;
        function good(t) { if (finished) return; finished = true; ok(t); }
        function bad(e) { if (finished) return; finished = true; fail(e); }
        try {
            var req = new Lampa.Reguest();
            req.native(url, function (r) {
                if (typeof r === 'object' && r !== null) { try { r = JSON.stringify(r); } catch (e) { r = ''; } }
                good(String(r || ''));
            }, function (e) {
                bad({ code: e && e.status === 0 ? 'timeout' : 'network_error' });
            }, false, { dataType: 'text', timeout: 20000, headers: { 'Referer': BASE + '/' } });
        } catch (e1) {
            try {
                var x = new XMLHttpRequest();
                x.open('GET', url, true);
                x.timeout = 20000;
                x.onload = function () { if (x.status >= 200 && x.status < 300) good(x.responseText); else bad({ code: 'http_' + x.status }); };
                x.onerror = function () { bad({ code: 'network_error' }); };
                x.ontimeout = function () { bad({ code: 'timeout' }); };
                x.send();
            } catch (e2) { bad({ code: 'network_error' }); }
        }
    }

    /* ------------------------------------------------------------------ время */

    var EPG = { t: 0, d: null };
    // fmtHM/dayLabel показывают время по часам устройства; расписание сайта разбирается в поясе сайта
    var TIME = { off: 0, tz: -new Date().getTimezoneOffset() * 60, t: 0 };
    var SCHED = {};
    var STREAM = {};
    var STREAM_TTL = 90000;

    function nowSec() { return Math.floor(new Date().getTime() / 1000); }
    function syncTime(cb) { cb(); }
    var ICON_TV = '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="13" rx="2"></rect><polyline points="8 2 12 6 16 2"></polyline></svg>';
    var ICON_SEARCH = '<svg viewBox="0 0 23 22" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="10" cy="9.6" r="8.4" stroke="currentColor" stroke-width="2.4"></circle><path d="M20.8 20.4L18.2 17.9" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"></path></svg>';

    function esc(s) {
        return String(s === undefined || s === null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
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


    function addStyle() {
        if ($('#viks-style').length) return;
        $('body').append('<style id="viks-style">' +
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



    /* ------------------------------------------------------ каналы и разделы */

    var LIST = {};
    var LIST_TTL = 600000;
    var IDMAP = { t: 0, d: null };
    var FEED = { t: 0, d: null };

    function parseList(html) {
        var re = /<a href="(\/[^"]+\.html)" title="([^"]*)"><img[^>]*src="([^"]+)"/g;
        var m, seen = {}, out = [], light = Lampa.Storage.get('viks_logobg', 'light') !== 'dark';
        while ((m = re.exec(html))) {
            if (seen[m[1]]) continue;
            seen[m[1]] = 1;
            out.push({
                id: m[1], name: trim(decEnt(m[2])), logo: absUrl(m[3]),
                epg_id: m[1], logo_tone: light ? 'dark' : ''
            });
        }
        return out;
    }

    function loadChannels(cat, ok, fail) {
        var path = cat === '' ? '/' : cat;
        var c = LIST[path];
        if (c && new Date().getTime() - c.t < LIST_TTL) return ok(c.list);
        fetchText(BASE + path, function (html) {
            var list = parseList(html);
            if (!list.length) return fail({ code: 'empty_list' });
            LIST[path] = { t: new Date().getTime(), list: list };
            ok(list);
        }, fail);
    }

    function getCats(cb) { cb(CATS); }
    function groupName() { return ''; }

    // у viks каждого канала достаточно адреса страницы: он же и «epg_id»
    function ensureEpg(ch, cb) {
        if (ch.epg_id === undefined || ch.epg_id === null) ch.epg_id = ch.id;
        cb();
    }

    /* ------------------------------------------------- «сейчас в эфире» (лента) */

    function parseIdMap(html) {
        var re = /<a href="([^"]+)" class="program_listing_link">[\s\S]*?<div id="pr(\d+)"/g;
        var m, map = {};
        while ((m = re.exec(html))) map[m[1]] = m[2];
        return map;
    }

    function feedItems(html) {
        var re = /<li[^>]*class="(\w+)"[^>]*>\s*<span class="kosssa">([^<]*)<\/span>\s*<span class="name">([\s\S]*?)<\/span>/g;
        var m, items = [];
        while ((m = re.exec(html))) items.push({ cls: m[1], time: trim(m[2]), title: cleanText(m[3]) });
        return items;
    }

    function hmOnDay(hm, ref) {
        var m = /(\d+):(\d+)/.exec(hm), stz = siteTz();
        var ds = Math.floor((ref + stz) / 86400) * 86400 - stz;
        return ds + parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60;
    }

    // из ленты берём то, что сервер пометил сам: active — идёт сейчас, следом — начало следующей передачи
    function buildEpgNow() {
        var out = {}, slug, entry, html, items, i, b, e, ts = nowSec();
        for (slug in IDMAP.d) {
            if (!IDMAP.d.hasOwnProperty(slug)) continue;
            entry = FEED.d[IDMAP.d[slug]];
            html = entry && (entry['1'] || entry[1]);
            if (!html) continue;
            items = feedItems(html);
            for (i = 0; i < items.length; i++) {
                if (items[i].cls !== 'active') continue;
                b = hmOnDay(items[i].time, ts);
                if (b > ts + 60) b -= 86400;
                if (items[i + 1]) {
                    e = hmOnDay(items[i + 1].time, b);
                    if (e <= b) e += 86400;
                } else e = b + 5400;
                if (e > ts) out[slug] = { begin_time: b, end_time: e, name: items[i].title };
                break;
            }
        }
        return out;
    }

    // «сейчас» по всем каналам (для карточек и правой колонки)
    function loadEpg(cb) {
        var now = new Date().getTime(), left = 2, bad = false;
        function done() {
            if (--left > 0) return;
            if (bad || !FEED.d || !IDMAP.d) return;
            EPG.d = buildEpgNow();
            EPG.t = new Date().getTime();
            cb(EPG.d);
        }
        if (EPG.d && now - EPG.t < 60000) return cb(EPG.d);
        if (IDMAP.d) left--;
        else {
            fetchText(BASE + '/chto-seychas-na-tv.html', function (h) {
                IDMAP.d = parseIdMap(h);
                IDMAP.t = new Date().getTime();
                done();
            }, function () { bad = true; done(); });
        }
        fetchText(BASE + '/epg_kanal/vse.txt?t=' + now, function (t) {
            try { FEED.d = JSON.parse(t); FEED.t = new Date().getTime(); } catch (e) { bad = true; }
            done();
        }, function () { bad = true; done(); });
    }

    /* ---------------------------------------- страница канала: поток + программа */

    function b64(s) { return window.btoa(s); }

    function decodeFile(f) {
        var n = 0, a, i;
        while (f.indexOf('#2') === 0 && n < 5) {
            a = f.substr(2);
            for (i = BK.length - 1; i >= 0; i--) a = a.replace(SEP + b64(BK[i]), '');
            try { f = decodeURIComponent(escape(window.atob(a))); }
            catch (e) { try { f = window.atob(a); } catch (e2) { return ''; } }
            n++;
        }
        return f;
    }

    function pageVars(html) {
        var re = /var\s+(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([0-9.]+))\s*;/g;
        var m, v = {};
        while ((m = re.exec(html))) v[m[1]] = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4]);
        return v;
    }

    function streamFromPage(html) {
        var fm = /file\s*:\s*"(#2[^"]*)"/.exec(html);
        var vars = pageVars(html), t, k;
        if (!fm) return '';
        t = decodeFile(fm[1]);
        if (!t) return '';
        for (k in FPV) {
            if (FPV.hasOwnProperty(k) && vars[FPV[k]] !== undefined) t = t.split('{' + k + '}').join(vars[FPV[k]]);
        }
        return /^https?:\/\//.test(t) && t.indexOf('{v') === -1 ? t : '';
    }

    // на странице канала лежит программа на сегодня (время — по часам сайта)
    function parseProgram(html) {
        var stz = siteTz(), t = nowSec();
        var dayStart = Math.floor((t + stz) / 86400) * 86400 - stz;
        var act = 0, cap = /<ul class="tabs__caption">([\s\S]*?)<\/ul>/.exec(html), parts, i, j, off, roll, prev, sec, out = [], re, m;
        if (cap) {
            parts = cap[1].split('<li');
            parts.shift();
            for (i = 0; i < parts.length; i++) if (/class="active"/.test(parts[i])) act = i;
        }
        parts = html.split('class="tabs__content');
        parts.shift();
        for (i = 0; i < parts.length; i++) {
            off = parts.length === 1 ? 0 : i - act;
            if (off < 0) continue;
            re = /<div class="time">(\d{1,2}):(\d{2})<\/div>\s*<div class="prname2">([\s\S]*?)<\/div>/g;
            roll = 0;
            prev = -1;
            while ((m = re.exec(parts[i]))) {
                sec = parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60;
                if (prev >= 0 && sec < prev) roll += 86400;
                prev = sec;
                out.push({ start: dayStart + off * 86400 + roll + sec, stop: 0, title: cleanText(m[3]) });
            }
        }
        out.sort(function (a, b) { return a.start - b.start; });
        for (j = 0; j < out.length; j++) out[j].stop = j + 1 < out.length ? out[j + 1].start : out[j].start + 5400;
        return out;
    }

    function parsePage(html) {
        return { url: streamFromPage(html), list: parseProgram(html) };
    }

    // одна загрузка страницы даёт и ссылку на поток, и программу: кладём в оба кэша
    function storePage(slug, info) {
        var n = new Date().getTime();
        if (info.url) STREAM[slug] = { t: n, url: info.url };
        if (!SCHED[slug] || !SCHED[slug].wait) SCHED[slug] = { t: info.list.length ? n : n - 240000, list: info.list, wait: null };
    }

    function fetchPage(slug, ok, fail) {
        fetchText(BASE + slug, function (html) {
            var info = parsePage(html);
            storePage(slug, info);
            ok(info);
        }, fail);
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
            s.t = new Date().getTime() - (list.length ? 0 : 240000);
            s.wait = null;
            for (i = 0; i < w.length; i++) w[i](list);
        }

        fetchPage(epgId, function (info) { finish(info.list); }, function () { finish([]); });
    }

    // телепрограмма канала на экране «Телепрограмма»
    function loadGuide(epgId, cb) { loadSched(epgId, cb); }

    /* ---------------------------------------------------------------- потоки */

    function streamFresh(ch) {
        var s = STREAM[ch.id];
        return s && new Date().getTime() - s.t < STREAM_TTL ? s.url : '';
    }

    function getStream(ch, ok, fail) {
        var u = streamFresh(ch);
        if (u) return ok(u);
        fetchPage(ch.id, function (info) {
            if (!info.url) return fail({ code: 'decode_error' });
            ok(info.url);
        }, fail);
    }

    // плеер просит адрес канала синхронно: если в кэше нет — пробуем синхронный запрос (может не пройти по CORS)
    var SYNC_ERR = '';

    function streamSync(ch) {
        var u = streamFresh(ch), x, info;
        if (u) return u;
        SYNC_ERR = '';
        try {
            x = new XMLHttpRequest();
            x.open('GET', BASE + ch.id, false);
            x.send();
            if (x.status >= 200 && x.status < 300) {
                info = parsePage(x.responseText);
                storePage(ch.id, info);
                if (info.url) return info.url;
                SYNC_ERR = 'decode_error';
            } else SYNC_ERR = 'http_' + x.status;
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

    // если плеер переключился на канал, которого нет в кэше, а синхронный запрос не прошёл:
    // загружаем ссылку и перезапускаем плеер на этом канале
    function recover(list, pos) {
        getStream(list[pos], function (url) {
            if (!PL.on || PL.ch !== list[pos]) return;
            try { Lampa.Player.close(); } catch (e) { /* ok */ }
            setTimeout(function () { openPlayer(list, pos, url); }, 300);
        }, function (e) { noty(errText(e)); });
    }

    /* ---------------------------------------------------------------- плеер */

    function openPlayer(list, idx, url) {
        var update = null;
        var data = { url: url, title: list[idx].name, position: idx, total: list.length, tv: true, headers: HDR, hls_type: Lampa.Storage.get('viks_hls', 'native') };

        if (typeof Lampa.Player.iptv !== 'function') {
            // старая Лампа без IPTV-плеера: играем один канал
            return Lampa.Player.play({ url: url, title: list[idx].name, tv: true, headers: HDR, hls_type: Lampa.Storage.get('viks_hls', 'native') });
        }

        PL.on = true;
        PL.ch = list[idx];
        infoInit();

        data.onGetChannel = function (position) {
            var c = list[position] || list[0];
            PL.ch = c;
            var channel = {
                id: c.id, name: c.name, group: groupName(c), icons: [], original: c,
                epg_id: c.epg_id, logo: c.logo, headers: HDR,
                url: position === idx && data.url ? data.url : streamSync(c)
            };
            if (!channel.url) {
                noty(errText({ code: SYNC_ERR || 'network_error' }));
                (function (p) { setTimeout(function () { recover(list, p); }, 50); })(position);
            }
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
        if (document.getElementById('viks-info-style')) return;
        var st = document.createElement('style');
        st.id = 'viks-info-style';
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
        if (window.viks_info_key) return;
        window.viks_info_key = true;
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
        var menuHead = $('<div class="ttv-menu__head"><div class="ttv-menu__title">Viks ТВ</div></div>');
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
            var items = [];
            if (menuOpen) return;
            menuOpen = true;
            items.push({ title: isFav(ch.id) ? 'Убрать из избранного' : 'В избранное', act: 'fav' });
            items.push({ title: 'Телепрограмма', act: 'epg' });

            selectList(ch.name, items, function (a) {
                menuOpen = false;
                if (a.act === 'fav') {
                    var added = toggleFav(ch);
                    el.toggleClass('isfav', added);
                    noty(added ? 'Добавлено в избранное' : 'Убрано из избранного');
                    if (cat === 'fav' && !added) reload();
                    else { Lampa.Controller.toggle('content'); repaint(); }
                } else if (a.act === 'epg') {
                    Lampa.Activity.push({ url: '', title: 'Телепрограмма', component: 'viks_epg', page: 1, channel: favSnap(ch) });
                }
            }, function () {
                menuOpen = false;
                repaint();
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

            listBody.append(el);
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
                if (!added) listBody.append($('<div class="ttv-msg"></div>').text(cat === 'fav'
                    ? 'Избранное пусто. Долгое нажатие на канал → «В избранное»' : 'Ничего не найдено'));
                else showDetails(chans[0]);
                self.activity.loader(false);
                if (!firstDone) { firstDone = true; self.activity.toggle(); }
                else if (added && isActive()) activate('list');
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

            var my = gen;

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

            loadChannels(cat, function (l) {
                if (destroyed || my !== gen) return;
                l = filterQ(l);
                onList(l, l.length, first);
            }, function (e) {
                if (destroyed || my !== gen) return;
                onFail(e, first);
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
            Lampa.Input.edit({ free: true, title: 'Поиск каналов', nosave: true, value: q }, function (v) {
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


    /* ------------------------------------------------------ меню/настройки */

    function addMenu() {
        if ($('.menu [data-action="viks_tv"]').length) return;
        var li = $('<li class="menu__item selector" data-action="viks_tv">' +
            '<div class="menu__ico">' + ICON_TV + '</div><div class="menu__text">Viks ТВ</div></li>');
        li.on('hover:enter', function () {
            Lampa.Activity.push({ url: '', title: 'Viks ТВ', component: 'viks_tv', page: 1 });
        });
        $('.menu .menu__list').eq(0).append(li);
    }

    function resetCaches() {
        LIST = {};
        SCHED = {};
        STREAM = {};
        EPG.d = null;
        EPG.t = 0;
        FEED = { t: 0, d: null };
        IDMAP = { t: 0, d: null };
    }

    function addSettings() {
        var vals = {}, i;
        if (!Lampa.SettingsApi) return;
        for (i = 0; i <= 12; i++) vals[String(i)] = 'UTC' + (i ? '+' + i : '');
        Lampa.SettingsApi.addComponent({ component: 'viks', name: 'Viks ТВ', icon: ICON_TV });
        Lampa.SettingsApi.addParam({
            component: 'viks',
            param: { name: 'viks_tz', type: 'select', values: vals, default: '3' },
            field: { name: 'Часовой пояс программы сайта', description: 'В каком времени viks.tv показывает программу (Москва — UTC+3)' },
            onChange: function () { resetCaches(); }
        });
        Lampa.SettingsApi.addParam({
            component: 'viks',
            param: { name: 'viks_logobg', type: 'select', values: { light: 'Светлый', dark: 'Тёмный' }, default: 'light' },
            field: { name: 'Фон под логотипами', description: 'Если логотипы не видно — смени фон' },
            onChange: function () { resetCaches(); }
        });
        Lampa.SettingsApi.addParam({
            component: 'viks',
            param: { name: 'viks_hls', type: 'select', values: { native: 'Нативный (без CORS)', hlsjs: 'Программный hls.js' }, default: 'native' },
            field: { name: 'Воспроизведение HLS', description: 'Нативный нужен для viks.tv: hls.js упирается в CORS' }
        });
        Lampa.SettingsApi.addParam({
            component: 'viks',
            param: { name: 'viks_reset', type: 'button' },
            field: { name: 'Сбросить кэш', description: 'Версия ' + VERSION },
            onChange: function () { resetCaches(); noty('Кэш сброшен'); }
        });
    }

    function start() {
        Lampa.Component.add('viks_tv', ChannelsComponent);
        Lampa.Component.add('viks_epg', EpgComponent);
        addSettings();
        addMenu();
    }

    // для проверки разбора вне Лампы
    window.viks_internal = { decodeFile: decodeFile, streamFromPage: streamFromPage, parsePage: parsePage, parseList: parseList, parseIdMap: parseIdMap, feedItems: feedItems };

    if (window.appready) start();
    else {
        Lampa.Listener.follow('app', function (e) {
            if (e.type === 'ready') start();
        });
    }
})();
