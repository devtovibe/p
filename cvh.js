(function () {
  'use strict';

  /*
   * CDNVideoHub direct — Lampa plugin, no Lampac server.
   * ES5 only (Chromium 38 / old TV WebView).
   *
   * API (open, no auth):
   *   GET https://plapi.cdnvideohub.com/api/v1/player/sv/playlist?pub=<pub>&aggr=<kp|imdb|tmdb|mali>&id=<id>
   *       -> flat list of {season, episode, voiceStudio, voiceType, vkId}
   *   GET https://plapi.cdnvideohub.com/api/v1/player/sv/video/<vkId>
   *       -> {sources: {hlsUrl, dashUrl, mpegFullHdUrl, mpegHighUrl, mpegMediumUrl, mpegLowUrl, mpegLowestUrl, mpegTinyUrl}}
   *
   * Config is hardcoded in CFG below.
   */

  if (window.cvh_plugin) return;
  window.cvh_plugin = true;

  var VERSION = '1.4.3';
  var API_DEFAULT = 'https://plapi.cdnvideohub.com/api/v1/player/sv';
  var CFG = {
    pub: '747',
    aggr: 'kp,imdb,tmdb,mali',
    referer: 'https://animego.org/',
    // Прокси для браузера (там Referer/Origin из JS не подделать). Формат: https://host/?url=<encoded>
    // Пусто = без прокси. Прокси должен слать Referer/Origin animego.org и отдавать CORS-заголовки.
    proxy: 'https://cvh-proxy.kiro41032.workers.dev/'
  };
  function api() { return API_DEFAULT; }
  var LAST = '';
  var QUALITY = [
    ['mpegFullHdUrl', '1080p'],
    ['mpegHighUrl', '720p'],
    ['mpegMediumUrl', '480p'],
    ['mpegLowUrl', '360p'],
    ['mpegLowestUrl', '240p'],
    ['mpegTinyUrl', '144p']
  ];

  /* ---------- helpers ---------- */

  // okcdn hotlink check: the inner <video> must not send the Lampa page as Referer.
  // Chromium < 45 (old webOS) understands only legacy "never"; newer engines take the last valid
  // value, so both metas are added: "never" first, "no-referrer" second.
  var REF_METAS = [];
  var REF_TIMER = 0;
  var CVH_ON = false; // true while our stream is in the inner player

  function noReferrer(on) {
    try {
      clearTimeout(REF_TIMER);
      if (on) {
        if (!REF_METAS.length) {
          ['never', 'no-referrer'].forEach(function (v) {
            var m = document.createElement('meta');
            m.name = 'referrer';
            m.content = v;
            document.head.appendChild(m);
            REF_METAS.push(m);
          });
        }
      } else {
        REF_METAS.forEach(function (m) {
          if (m.parentNode) m.parentNode.removeChild(m);
        });
        REF_METAS = [];
      }
    } catch (e) {}
  }

  // Player 'destroy' also fires when switching episodes: drop the meta only if no new 'start' follows
  function noReferrerLater() {
    clearTimeout(REF_TIMER);
    REF_TIMER = setTimeout(function () {
      noReferrer(false);
      CVH_ON = false;
    }, 15000);
  }

  // Lampa creates <video crossorigin="anonymous"> => media is fetched in CORS mode.
  // okcdn/vk mp4 do not send Access-Control-Allow-Origin, so the inner player fails while
  // external players (no CORS) work. Without the attribute a plain no-cors fetch is used.
  function stripCors(v) {
    try {
      if (v && v.hasAttribute && v.hasAttribute('crossorigin')) {
        v.removeAttribute('crossorigin');
        return true;
      }
    } catch (e) {}
    return false;
  }
  function reloadVideo(v) {
    try {
      v.load();
      var p = v.play();
      if (p && p['catch']) p['catch'](function () {});
    } catch (e) {}
  }
  function isPlayerVideo(v) {
    return !!v && v.tagName === 'VIDEO' && String(v.className).indexOf('player-video__video') >= 0;
  }

  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function parse(data) {
    if (typeof data === 'string') {
      try { return JSON.parse(data); } catch (e) { return null; }
    }
    return data || null;
  }

  // native first, then ajax; last raw answer is kept for on-screen diagnostics
  function request(net, url, ok, fail) {
    var full = url;
    var opt = { dataType: 'text', timeout: 10000 };
    var ref = CFG.referer;
    if (ref) {
      var m = ref.match(/^(https?:\/\/[^\/]+)/i);
      opt.headers = { 'Referer': ref };
      if (m) opt.headers['Origin'] = m[1];
    }
    function good(t) {
      LAST = (typeof t === 'string' ? t : JSON.stringify(t)).slice(0, 240);
      var j = parse(t);
      if (j) ok(j); else fail();
    }
    function direct() {
      net['native'](full, good, function (e1) {
        net.silent(full, good, function (e2) {
          var st = (e2 && e2.status) || (e1 && e1.status) || 0;
          if (CFG.proxy && !tried_proxy) return viaProxy(st);
          LAST = 'ERR ' + st + ' ' + url;
          fail();
        }, false, opt);
      }, false, opt);
    }
    var tried_proxy = false;
    function viaProxy(prev) {
      tried_proxy = true;
      var purl = CFG.proxy + (CFG.proxy.indexOf('?') >= 0 ? '&' : '?') + 'url=' + encodeURIComponent(full);
      net.silent(purl, good, function (e3) {
        LAST = 'ERR ' + ((e3 && e3.status) || prev || 0) + ' (proxy) ' + url;
        fail();
      }, false, { dataType: 'text', timeout: 15000 });
    }
    // всё идёт через прокси: геоблок, плюс воркер подменяет ссылки на видео
    if (CFG.proxy) viaProxy(0); else direct();
  }

  function extractItems(json) {
    if (!json) return [];
    if (Array.isArray(json)) return json;
    var keys = ['items', 'playlist', 'data', 'list', 'videos'];
    var i, k, v;
    for (i = 0; i < keys.length; i++) {
      v = json[keys[i]];
      if (Array.isArray(v)) return v;
      if (v && Array.isArray(v.items)) return v.items;
    }
    for (k in json) if (Array.isArray(json[k])) return json[k];
    return [];
  }

  function normalize(list, serial) {
    var out = [];
    list.forEach(function (e) {
      var id = e.vkId || e.vk_id || e.id;
      if (!id) return;
      var vs = e.voiceStudio || e.studio || '';
      var vt = e.voiceType || '';
      var voice = vs ? (vt ? vs + ' (' + vt + ')' : vs) : (vt || 'Оригинал');
      out.push({
        id: id,
        season: parseInt(e.season, 10) || (serial ? 1 : 0),
        episode: parseInt(e.episode, 10) || 0,
        voice: voice
      });
    });
    return out;
  }

  function getPlaylist(net, pub, aggr, id, cb) {
    var url = api() + '/playlist?pub=' + encodeURIComponent(pub) + '&aggr=' + encodeURIComponent(aggr) + '&id=' + encodeURIComponent(id);
    request(net, url, function (json) {
      cb(extractItems(json));
    }, function () {
      cb(null);
    });
  }

  var Q_WORDS = [['4k', 2160], ['2k', 1440], ['qhd', 1440], ['fullhd', 1080], ['fhd', 1080],
    ['lowest', 240], ['low', 360], ['tiny', 144], ['medium', 480], ['high', 720], ['hd', 720]];

  function qualityOf(key) {
    var k = String(key).toLowerCase();
    var m = k.match(/(\d{3,4})\s*p?/);
    if (m) {
      var n = parseInt(m[1], 10);
      if (n >= 100 && n <= 4320) return n;
    }
    for (var i = 0; i < Q_WORDS.length; i++) if (k.indexOf(Q_WORDS[i][0]) >= 0) return Q_WORDS[i][1];
    return 0;
  }

  function isUrl(s) {
    return typeof s === 'string' && /^(https?:)?\/\//.test(s);
  }
  function fixUrl(s) {
    return s.indexOf('//') === 0 ? 'https:' + s : s;
  }

  // shape-agnostic search for stream links anywhere in the answer
  function collect(node, key, out, depth) {
    if (node === null || node === undefined || depth > 7) return;
    var k = String(key || '');
    if (typeof node === 'string') {
      if (!isUrl(node) || /poster|thumb|image|cover|preview|storyboard|vtt|subtitle|sprite/i.test(k)) return;
      var u = fixUrl(node);
      if (/hls|m3u8/i.test(k) || /\.m3u8/i.test(u)) { if (!out.hls) out.hls = u; }
      else if (/dash|mpd/i.test(k) || /\.mpd/i.test(u)) { if (!out.dash) out.dash = u; }
      else {
        var q = qualityOf(k);
        if (q) out.mp4[q + 'p'] = u;
        else if (!out.any && /\.mp4|okcdn|vkuser|mycdn/i.test(u)) out.any = u;
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(function (n) { collect(n, key, out, depth + 1); });
      return;
    }
    if (typeof node === 'object') {
      var link = node.url || node.src || node.file || node.link;
      var ql = node.quality || node.label || node.height || node.resolution || node.name;
      if (isUrl(link) && ql !== undefined && !/m3u8|\.mpd/i.test(link)) {
        var n = qualityOf(ql);
        if (n) { out.mp4[n + 'p'] = fixUrl(link); return; }
      }
      for (var p in node) collect(node[p], p, out, depth + 1);
    }
  }

  function getStreams(net, vkId, cb) {
    request(net, api() + '/video/' + encodeURIComponent(vkId), function (json) {
      var out = { mp4: {}, hls: '', dash: '', any: '' };
      collect(json, '', out, 0);
      var nums = Lampa.Arrays.getKeys(out.mp4).map(function (k) { return parseInt(k, 10); });
      nums.sort(function (a, b) { return b - a; });
      var q = {};
      nums.forEach(function (n) { q[n + 'p'] = out.mp4[n + 'p']; });
      var url = '';
      if (nums.length) {
        var want = parseInt(Lampa.Storage.field('video_quality_default'), 10) || 1080;
        url = q[nums[nums.length - 1] + 'p'];
        for (var i = 0; i < nums.length; i++) {
          if (nums[i] <= want) { url = q[nums[i] + 'p']; break; }
        }
      } else {
        url = out.hls || out.any || out.dash || '';
      }
      if (!url) return cb(null);
      if (nums.length && out.hls) q['HLS'] = out.hls;
      cb({ url: url, quality: nums.length ? q : undefined });
    }, function () {
      cb(null);
    });
  }

  function resolveIds(movie, serial, cb) {
    var tmdb = (['cub', 'tmdb'].indexOf(movie.source || 'tmdb') >= 0) ? movie.id : movie.tmdb_id;
    var ids = {
      kp: movie.kinopoisk_id || movie.kp_id || '',
      imdb: movie.imdb_id || '',
      tmdb: tmdb || '',
      mali: movie.mal_id || ''
    };
    if (ids.imdb || !tmdb || !Lampa.Api || !Lampa.Api.sources || !Lampa.Api.sources.tmdb) return cb(ids);
    Lampa.Api.sources.tmdb.get((serial ? 'tv/' : 'movie/') + tmdb + '/external_ids', {}, function (j) {
      if (j && j.imdb_id) ids.imdb = j.imdb_id;
      cb(ids);
    }, function () {
      cb(ids);
    });
  }

  /* ---------- component ---------- */

  function component(object) {
    var network = new Lampa.Reguest();
    var scroll = new Lampa.Scroll({ mask: true, over: true });
    var files = new Lampa.Explorer(object);
    var filter = new Lampa.Filter(object);
    var movie = object.movie || {};
    var serial = !!movie.name;
    var entries = [];
    var images = [];
    var last;
    var initialized;

    function choiceAll() {
      return Lampa.Storage.get('cvh_choice', '{}');
    }
    this.getChoice = function () {
      var c = choiceAll()[movie.id] || {};
      return { season: c.season || 0, voice: c.voice || '' };
    };
    this.saveChoice = function (c) {
      var all = choiceAll();
      all[movie.id] = c;
      Lampa.Storage.set('cvh_choice', all);
    };

    this.create = function () {
      return this.render();
    };

    this.initialize = function () {
      var _this = this;
      this.loading(true);

      filter.onBack = function () { _this.start(); };
      filter.onSelect = function (type, a, b) {
        if (type !== 'filter') return;
        if (a.reset) {
          _this.saveChoice({ season: 0, voice: '' });
        } else {
          var c = _this.getChoice();
          c[a.stype] = b.value;
          _this.saveChoice(c);
        }
        setTimeout(Lampa.Select.close, 10);
        _this.build();
      };
      if (filter.addButtonBack) filter.addButtonBack();

      scroll.body().addClass('torrent-list');
      files.appendFiles(scroll.render());
      files.appendHead(filter.render());
      scroll.minus(files.render().find('.explorer__files-head'));
      filter.render().find('.filter--search, .filter--sort').remove();
      scroll.body().append(Lampa.Template.get('cvh_loading', {}));
      Lampa.Controller.enable('content');
      this.loading(false);

      this.load();
    };

    this.load = function () {
      var _this = this;
      var pub = CFG.pub;
      var order = CFG.aggr.split(',');
      var tried = [];
      var netfail = 0;

      resolveIds(movie, serial, function (ids) {
        (function next(i) {
          if (i >= order.length) {
            if (tried.length && netfail == tried.length) {
              return _this.empty('Нет ответа от plapi.cdnvideohub.com.');
            }
            return _this.empty(tried.length ? 'Пробовал: ' + tried.join(', ') + ' (pub=' + pub + ')' : 'Нет ID для поиска (kp / imdb / tmdb).');
          }
          var a = order[i].replace(/\s+/g, '');
          var id = ids[a];
          if (!id) return next(i + 1);
          tried.push(a + '=' + id);
          getPlaylist(network, pub, a, id, function (list) {
            if (list === null) netfail++;
            if (list && list.length) {
              entries = normalize(list, serial);
              if (entries.length) return _this.build();
            }
            next(i + 1);
          });
        })(0);
      });
    };

    this.build = function () {
      var saved = this.getChoice();
      var seasons = [];
      var voices = [];
      var season = 0;
      var voice = '';
      var pool = entries;

      if (serial) {
        entries.forEach(function (e) {
          if (seasons.indexOf(e.season) < 0) seasons.push(e.season);
        });
        seasons.sort(function (a, b) { return a - b; });
        season = seasons.indexOf(saved.season) >= 0 ? saved.season : seasons[0];
        pool = entries.filter(function (e) { return e.season == season; });
      }

      pool.forEach(function (e) {
        if (voices.indexOf(e.voice) < 0) voices.push(e.voice);
      });

      var items;
      if (serial) {
        voice = voices.indexOf(saved.voice) >= 0 ? saved.voice : voices[0];
        items = pool.filter(function (e) { return e.voice == voice; });
        items.sort(function (a, b) { return a.episode - b.episode; });
      } else {
        items = pool;
      }

      var select = [];
      function add(stype, title, values, labels, current) {
        select.push({
          title: title,
          subtitle: labels[values.indexOf(current)],
          stype: stype,
          items: values.map(function (v, i) {
            return { title: labels[i], value: v, selected: v === current, index: i };
          })
        });
      }
      select.push({ title: Lampa.Lang.translate('torrent_parser_reset'), reset: true });
      var chosen = [];
      if (serial && voices.length) {
        add('voice', 'Озвучка', voices, voices, voice);
        chosen.push('Озвучка: ' + voice);
      }
      if (serial && seasons.length) {
        add('season', Lampa.Lang.translate('torrent_serial_season'), seasons, seasons.map(function (s) { return 'Сезон ' + s; }), season);
        chosen.push('Сезон ' + season);
      }
      filter.set('filter', select);
      filter.chosen('filter', chosen);
      if (!serial) filter.render().find('.filter--filter').addClass('hide');

      this.draw(items);
    };

    this.draw = function (items) {
      var _this = this;
      if (!items.length) return this.empty('Пусто для выбранного сезона/озвучки.');

      scroll.clear();
      this.clearImages();
      var viewed = Lampa.Storage.cache('online_view', 5000, []);
      var otitle = movie.original_title || movie.original_name || '';
      var runtime = movie.runtime ? Lampa.Utils.secondsToTime(movie.runtime * 60, true) : '';
      var imgsrc = movie.backdrop_path || movie.poster_path;

      items.forEach(function (el, index) {
        var epnum = el.episode || index + 1;
        var hash_timeline = Lampa.Utils.hash(serial ? [el.season, el.season > 10 ? ':' : '', el.episode, otitle].join('') : otitle);
        var hash_behold = Lampa.Utils.hash(serial ? [el.season, el.season > 10 ? ':' : '', el.episode, otitle, el.voice].join('') : otitle + el.voice);

        el.title = serial ? 'Серия ' + epnum : el.voice;
        el.timeline = Lampa.Timeline.view(hash_timeline);

        var html = Lampa.Template.get('cvh_item', {
          title: esc(el.title),
          time: runtime,
          info: esc(serial ? el.voice : (movie.title || '')),
          quality: ''
        });
        var image = html.find('.cvh-item__img');
        var loader = html.find('.cvh-item__loader');

        if (serial) image.append('<div class="cvh-item__num">' + ('0' + epnum).slice(-2) + '</div>');
        if (imgsrc) {
          var img = html.find('img')[0];
          img.onerror = function () { loader.remove(); };
          img.onload = function () { image.addClass('cvh-item__img--loaded'); loader.remove(); };
          img.src = Lampa.TMDB.image('t/p/w300' + imgsrc);
          images.push(img);
          el.thumbnail = img.src;
        } else {
          loader.remove();
        }

        html.find('.cvh-item__timeline').append(Lampa.Timeline.render(el.timeline));

        if (viewed.indexOf(hash_behold) !== -1) {
          image.append('<div class="cvh-item__viewed">' + Lampa.Template.get('icon_viewed', {}, true) + '</div>');
        }

        el.mark = function () {
          var v = Lampa.Storage.cache('online_view', 5000, []);
          if (v.indexOf(hash_behold) == -1) {
            v.push(hash_behold);
            Lampa.Storage.set('online_view', v);
            if (!html.find('.cvh-item__viewed').length) {
              image.append('<div class="cvh-item__viewed">' + Lampa.Template.get('icon_viewed', {}, true) + '</div>');
            }
          }
        };

        html.on('hover:focus', function (e) {
          last = e.target;
          scroll.update($(e.target), true);
        });
        html.on('hover:enter', function () {
          _this.play(el, items);
        });

        scroll.append(html);
      });

      Lampa.Controller.enable('content');
    };

    this.resolve = function (el, cb) {
      getStreams(network, el.id, cb);
    };

    this.toPlay = function (el) {
      return {
        title: el.title,
        url: '',
        timeline: el.timeline,
        season: el.season || undefined,
        episode: el.episode || undefined,
        voice_name: el.voice,
        thumbnail: el.thumbnail,
        callback: el.mark
      };
    };

    // external players (Just+, MX, etc.) get the playlist serialized to JSON, so lazy
    // function-urls are lost: they only see the current episode. Resolve all links up front.
    function isExternalPlayer() {
      try {
        var p = Lampa.Storage.field('player') || '';
        return !!p && ['inner', 'lampa', 'tizen', 'orsay', 'ios', 'webos'].indexOf(p) < 0;
      } catch (e) {
        return false;
      }
    }

    this.resolveAll = function (items, el, s, done) {
      var _this = this;
      var idx = items.indexOf(el);
      var list = items.slice(idx < 0 ? 0 : idx, (idx < 0 ? 0 : idx) + 31); // current + next 30
      var total = list.length;
      var result = new Array(total);
      var finished = 0;
      var next = 0;
      var LIMIT = 4;
      var closed = false;

      function finish() {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        done(result.filter(function (c) { return !!c; }));
      }

      var timer = setTimeout(finish, 12000);

      function worker() {
        if (closed || next >= total) return;
        var i = next++;
        var e = list[i];

        function complete() {
          finished++;
          if (finished >= total) finish();
          else worker();
        }

        if (e === el) {
          var c0 = _this.toPlay(e);
          c0.url = s.url;
          c0.quality = s.quality;
          result[i] = c0;
          complete();
        } else {
          _this.resolve(e, function (r) {
            if (closed) return;
            if (r && r.url) {
              var c = _this.toPlay(e);
              c.url = r.url;
              c.quality = r.quality;
              result[i] = c;
            }
            complete();
          });
        }
      }

      for (var k = 0; k < Math.min(LIMIT, total); k++) worker();

      return function () {
        closed = true;
        clearTimeout(timer);
      };
    };

    this.play = function (el, items) {
      var _this = this;
      var cancel = null;
      Lampa.Loading.start(function () {
        network.clear();
        if (cancel) cancel();
      });
      this.resolve(el, function (s) {
        if (!s) {
          Lampa.Loading.stop();
          return Lampa.Noty.show('CVH: нет ссылки. Ответ: ' + LAST, { time: 10000 });
        }

        var first = _this.toPlay(el);
        first.url = s.url;
        first.quality = s.quality;

        // external player + series: resolve every episode link before launching
        if (serial && items.length > 1 && isExternalPlayer()) {
          cancel = _this.resolveAll(items, el, s, function (playlist) {
            Lampa.Loading.stop();
            if (!playlist.length) playlist = [first];
            first.playlist = playlist;
            Lampa.Player.play(first);
            Lampa.Player.playlist(playlist);
            el.mark();
          });
          return;
        }

        Lampa.Loading.stop();

        var playlist = [];
        if (serial && items.length > 1) {
          items.forEach(function (e) {
            var cell = _this.toPlay(e);
            if (e === el) {
              cell.url = s.url;
              cell.quality = s.quality;
            } else {
              cell.url = function (call) {
                _this.resolve(e, function (r) {
                  if (r) {
                    cell.url = r.url;
                    cell.quality = r.quality;
                    e.mark();
                  } else {
                    cell.url = '';
                    Lampa.Noty.show('CVH: нет ссылки. Ответ: ' + LAST, { time: 10000 });
                  }
                  call();
                });
              };
            }
            playlist.push(cell);
          });
          first.playlist = playlist;
        } else {
          playlist.push(first);
        }

        CVH_ON = true;
        noReferrer(true);
        Lampa.Player.play(first);
        Lampa.Player.playlist(playlist);
        el.mark();
      });
    };

    this.clearImages = function () {
      images.forEach(function (img) {
        img.onerror = function () {};
        img.onload = function () {};
        img.src = '';
      });
      images = [];
    };

    this.empty = function (msg) {
      var html = Lampa.Template.get('cvh_empty', {
        title: Lampa.Lang.translate('empty_title_two'),
        text: esc(msg || Lampa.Lang.translate('empty_text'))
      });
      scroll.clear();
      scroll.append(html);
      this.loading(false);
    };

    this.loading = function (status) {
      if (status) this.activity.loader(true);
      else {
        this.activity.loader(false);
        this.activity.toggle();
      }
    };

    this.start = function () {
      if (Lampa.Activity.active().activity !== this.activity) return;
      if (!initialized) {
        initialized = true;
        this.initialize();
      }
      Lampa.Background.immediately(Lampa.Utils.cardImgBackgroundBlur(movie));
      Lampa.Controller.add('content', {
        toggle: function () {
          Lampa.Controller.collectionSet(scroll.render(), files.render());
          Lampa.Controller.collectionFocus(last || false, scroll.render());
        },
        up: function () {
          if (Navigator.canmove('up')) Navigator.move('up');
          else Lampa.Controller.toggle('head');
        },
        down: function () {
          Navigator.move('down');
        },
        right: function () {
          if (Navigator.canmove('right')) Navigator.move('right');
          else filter.show(Lampa.Lang.translate('title_filter'), 'filter');
        },
        left: function () {
          if (Navigator.canmove('left')) Navigator.move('left');
          else Lampa.Controller.toggle('menu');
        },
        back: this.back.bind(this)
      });
      Lampa.Controller.toggle('content');
    };

    this.render = function () {
      return files.render();
    };
    this.back = function () {
      Lampa.Activity.backward();
    };
    this.pause = function () {};
    this.stop = function () {};
    this.destroy = function () {
      network.clear();
      this.clearImages();
      files.destroy();
      scroll.destroy();
    };
  }

  /* ---------- registration ---------- */

  var CSS = '' +
    '.cvh-item{position:relative;border-radius:.3em;background-color:rgba(0,0,0,0.3);display:flex}' +
    '.cvh-item+.cvh-item{margin-top:1.5em}' +
    '.cvh-item__body{padding:1.2em;line-height:1.3;flex-grow:1;position:relative;min-width:0}' +
    '.cvh-item__img{position:relative;width:13em;flex-shrink:0;min-height:8.2em}' +
    '.cvh-item__img>img{position:absolute;top:0;left:0;width:100%;height:100%;object-fit:cover;border-radius:.3em;opacity:0;transition:opacity .3s}' +
    '.cvh-item__img--loaded>img{opacity:1}' +
    '.cvh-item__loader{position:absolute;top:50%;left:50%;width:2em;height:2em;margin-left:-1em;margin-top:-1em;background:url(./img/loader.svg) no-repeat center center;background-size:contain}' +
    '.cvh-item__num{position:absolute;top:0;left:0;right:0;bottom:0;display:flex;align-items:center;justify-content:center;font-size:2em}' +
    '.cvh-item__viewed{position:absolute;top:1em;left:1em;background:rgba(0,0,0,0.45);border-radius:100%;padding:.25em;font-size:.76em}' +
    '.cvh-item__viewed>svg{width:1.5em !important;height:1.5em !important}' +
    '.cvh-item__head,.cvh-item__footer{display:flex;justify-content:space-between;align-items:center}' +
    '.cvh-item__title{font-size:1.7em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.cvh-item__time{padding-left:2em;white-space:nowrap}' +
    '.cvh-item__timeline{margin:.8em 0}' +
    '.cvh-item__timeline>.time-line{display:block !important}' +
    '.cvh-item__info{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.cvh-item.focus::after{content:"";position:absolute;top:-0.6em;left:-0.6em;right:-0.6em;bottom:-0.6em;border-radius:.7em;border:solid .3em #fff;z-index:-1;pointer-events:none}' +
    '.cvh-empty{line-height:1.4}' +
    '.cvh-empty__title{font-size:1.8em;margin-bottom:.3em}' +
    '.cvh-empty__text{font-size:1.2em;font-weight:300;margin-bottom:1.6em}' +
    '@media screen and (max-width:480px){.cvh-item__img{width:7em;min-height:6em}.cvh-item__title{font-size:1.4em}}';

  var ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">' +
    '<circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="2"/>' +
    '<path d="M16 12L10 15.5V8.5L16 12Z" fill="currentColor"/></svg>';

  function open(movie) {
    Lampa.Activity.push({
      url: '',
      title: 'CDNVideoHub',
      component: 'cvh',
      movie: movie,
      page: 1
    });
  }

  function addButton(render, movie) {
    if (!render || !movie || render.find('.cvh--button').length) return;
    var btn = $('<div class="full-start__button selector view--cvh cvh--button" data-subtitle="CDNVideoHub v' + VERSION + '">' + ICON + '<span>CVH</span></div>');
    btn.on('hover:enter', function () { open(movie); });
    var anchor = render.find('.view--torrent');
    if (anchor.length) anchor.after(btn);
    else render.find('.full-start__buttons, .full-start-new__buttons').first().append(btn);
  }

  function startPlugin() {
    var manifest = {
      type: 'video',
      version: VERSION,
      name: 'CDNVideoHub',
      description: 'Прямой парсинг CDNVideoHub без сервера',
      component: 'cvh',
      onContextMenu: function () {
        return { name: 'Смотреть (CVH)', description: '' };
      },
      onContextLauch: function (movie) {
        open(movie);
      }
    };
    // не затираем манифест другого плагина (online.js)
    if (!Lampa.Manifest.plugins) Lampa.Manifest.plugins = manifest;

    Lampa.Component.add('cvh', component);

    Lampa.Template.add('cvh_item',
      '<div class="cvh-item selector">' +
        '<div class="cvh-item__img"><img alt=""><div class="cvh-item__loader"></div></div>' +
        '<div class="cvh-item__body">' +
          '<div class="cvh-item__head"><div class="cvh-item__title">{title}</div><div class="cvh-item__time">{time}</div></div>' +
          '<div class="cvh-item__timeline"></div>' +
          '<div class="cvh-item__footer"><div class="cvh-item__info">{info}</div><div class="cvh-item__quality">{quality}</div></div>' +
        '</div>' +
      '</div>');
    Lampa.Template.add('cvh_loading',
      '<div class="cvh-empty"><div class="broadcast__scan"><div></div></div>' +
      '<div class="cvh-empty__text selector">Загрузка…</div></div>');
    Lampa.Template.add('cvh_empty',
      '<div class="cvh-empty"><div class="cvh-empty__title">{title}</div>' +
      '<div class="cvh-empty__text selector">{text}</div></div>');

    if (!$('#cvh-css').length) $('head').append('<style id="cvh-css">' + CSS + '</style>');

    try {
      Lampa.Player.listener.follow('start', function () {
        if (CVH_ON) noReferrer(true); // cancels pending removal after episode switch
      });
      Lampa.Player.listener.follow('ready', function () {
        if (!CVH_ON) return;
        var v = document.querySelector('video.player-video__video');
        if (stripCors(v)) reloadVideo(v);
      });
      Lampa.Player.listener.follow('destroy', function () {
        if (CVH_ON) noReferrerLater();
      });
      Lampa.Player.listener.follow('close', function () {
        noReferrer(false);
        CVH_ON = false;
      });
    } catch (e) {}

    // fallback: CORS failure on a video that still has crossorigin (quality switch, new element)
    document.addEventListener('error', function (e) {
      var v = e.target;
      if (!CVH_ON || !isPlayerVideo(v) || !v.hasAttribute('crossorigin')) return;
      stripCors(v);
      e.stopImmediatePropagation(); // hide this first failure from Lampa's error handler
      reloadVideo(v);
    }, true);

    Lampa.Listener.follow('full', function (e) {
      if (e.type == 'complite') addButton(e.object.activity.render(), e.data.movie);
    });

    try {
      var act = Lampa.Activity.active();
      if (act && act.component == 'full') addButton(act.activity.render(), act.card);
    } catch (e) {}
  }

  if (window.appready) startPlugin();
  else {
    Lampa.Listener.follow('app', function (e) {
      if (e.type == 'ready') startPlugin();
    });
  }
})();
