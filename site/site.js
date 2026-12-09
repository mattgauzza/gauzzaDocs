/* gauzzaDocs landing page: pick the right installer, fill in the latest release
   and keep the outline in step with the page. */
(function () {
  'use strict';

  var RELEASES = 'https://github.com/mattgauzza/gauzzaDocs/releases/latest';
  var API = 'https://api.github.com/repos/mattgauzza/gauzzaDocs/releases/latest';
  var CACHE_KEY = 'gauzzadocs-latest-release';
  var CACHE_MS = 30 * 60 * 1000;

  var PLATFORMS = {
    windows: { asset: 'win', label: 'Download for Windows', note: '' },
    mac: { asset: 'mac', label: 'Download for Mac (Apple Silicon)', note: 'For Macs with Apple Silicon' },
    linux: { asset: 'appimage', label: 'Download for Linux', note: 'AppImage' },
    mobile: { asset: null, label: 'See downloads on GitHub', note:'gauzzaDocs is a desktop app for Windows, macOS and Linux' },
    other: { asset: null, label: 'Download from GitHub', note: 'For Windows, macOS and Linux' }
  };

  function detectOS() {
    var ua = navigator.userAgent || '';
    var uaData = navigator.userAgentData;
    var platform = (uaData && uaData.platform) || navigator.platform || '';
    if ((uaData && uaData.mobile) || /android|iphone|ipad|ipod/i.test(ua)) return 'mobile';
    if (/mac/i.test(platform) || /macintosh|mac os x/i.test(ua)) {
      // iPadOS reports itself as a Mac but has a touch screen.
      return navigator.maxTouchPoints > 1 ? 'mobile' : 'mac';
    }
    if (/win/i.test(platform) || /windows/i.test(ua)) return 'windows';
    if (/cros/i.test(platform + ' ' + ua)) return 'other';
    if (/linux|x11/i.test(platform + ' ' + ua)) return 'linux';
    return 'other';
  }

  function each(selector, fn) {
    Array.prototype.forEach.call(document.querySelectorAll(selector), fn);
  }

  var os = detectOS();
  var plat = PLATFORMS[os];
  var version = '';

  var primary = document.getElementById('dl-primary');
  var label = document.getElementById('dl-label');
  var meta = document.getElementById('dl-meta');

  function renderMeta() {
    if (!meta) return;
    var parts = [];
    if (version) parts.push('Version ' + version);
    if (plat.note) parts.push(plat.note);
    meta.textContent = parts.length ? parts.join('. ') + '.' : '';
  }

  if (label) label.textContent = plat.label;
  renderMeta();

  // The detected platform is the big button, so take it out of the list of other downloads.
  each('.dl-alt [data-os="' + os + '"]', function (li) { li.hidden = true; });

  // Keep only the install note that matches this computer. Phones don't need one.
  var note = document.getElementById('install-note');
  if (note) {
    if (os === 'mobile') {
      note.hidden = true;
    } else if (os !== 'other') {
      each('#install-note [data-os]', function (p) {
        if (p.getAttribute('data-os') !== os) p.hidden = true;
      });
    }
  }

  // ---------- latest release ----------

  function isGitHubUrl(u) {
    return typeof u === 'string' && /^https:\/\/github\.com\//.test(u);
  }

  function pickAssets(list) {
    var exes = [];
    var dmgs = [];
    var found = {};
    (Array.isArray(list) ? list : []).forEach(function (a) {
      var name = String((a && a.name) || '');
      var url = a && a.browser_download_url;
      if (!isGitHubUrl(url) || /\.blockmap$/i.test(name)) return;
      if (/\.exe$/i.test(name)) exes.push(a);
      else if (/\.dmg$/i.test(name)) dmgs.push(a);
      else if (/\.appimage$/i.test(name)) found.appimage = found.appimage || url;
      else if (/\.deb$/i.test(name)) found.deb = found.deb || url;
    });
    var exe = exes.filter(function (a) { return /setup/i.test(a.name); })[0] || exes[0];
    var dmg = dmgs.filter(function (a) { return /arm64/i.test(a.name); })[0] || dmgs[0];
    if (exe) found.win = exe.browser_download_url;
    if (dmg) found.mac = dmg.browser_download_url;
    return found;
  }

  function apply(info) {
    if (!info || !info.assets) return;
    version = info.version || '';
    renderMeta();
    each('a[data-asset]', function (a) {
      var url = info.assets[a.getAttribute('data-asset')];
      if (url) a.href = url;
    });
    if (primary) primary.href = (plat.asset && info.assets[plat.asset]) || RELEASES;
  }

  function readCache() {
    try {
      var raw = sessionStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var cached = JSON.parse(raw);
      if (cached && Date.now() - cached.time < CACHE_MS) return cached.info;
    } catch (e) {}
    return null;
  }

  function writeCache(info) {
    try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ time: Date.now(), info: info })); } catch (e) {}
  }

  function loadRelease() {
    var cached = readCache();
    if (cached) { apply(cached); return; }
    if (!window.fetch) return;

    var controller = window.AbortController ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 8000) : null;

    fetch(API, controller ? { signal: controller.signal } : undefined)
      .then(function (res) {
        if (!res.ok) throw new Error('GitHub answered ' + res.status);
        return res.json();
      })
      .then(function (release) {
        var tag = String(release.tag_name || release.name || '').trim();
        var info = {
          version: tag.replace(/^v(?=\d)/i, ''),
          assets: pickAssets(release.assets)
        };
        writeCache(info);
        apply(info);
      })
      .catch(function () {
        // Every link already points at the releases page, so there's nothing else to do.
      })
      .then(function () { if (timer) clearTimeout(timer); });
  }

  loadRelease();

  // ---------- Mac: explain the first-open warning before the download ----------
  // The app isn't notarized by Apple, so macOS blocks it the first time. A Mac download link opens a short guide
  // first; the guide's own button downloads. Without dialog support the links download as before.

  var macGuide = document.getElementById('mac-guide');
  var macDownload = document.getElementById('mac-guide-download');
  if (macGuide && typeof macGuide.showModal === 'function') {
    var macLinks = Array.prototype.slice.call(document.querySelectorAll('.dl-alt a[data-asset="mac"]'));
    if (os === 'mac' && primary) macLinks.push(primary);
    macLinks.forEach(function (link) {
      link.addEventListener('click', function (event) {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        macDownload.querySelector('span').textContent = 'Download the .dmg';
        macGuide.showModal();
        var copy = macGuide.querySelector(".mac-guide-copy");
        (copy || macDownload).focus();
      });
    });
    // The guide stays open while it downloads: the steps are what you need next.
    macDownload.addEventListener('click', function () {
      setTimeout(function () { macDownload.querySelector('span').textContent = 'Download again'; }, 300);
    });
    each('.mac-guide-copy', function (button) {
      button.addEventListener('click', function () {
        var code = document.getElementById(button.getAttribute('data-copy'));
        var text = code.textContent;
        var done = function (label) {
          button.textContent = label;
          setTimeout(function () { button.textContent = 'Copy'; }, 2000);
          if (label !== 'Copied') window.getSelection().selectAllChildren(code);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () { done('Copied'); }, function () { done('Select and copy'); });
        } else {
          done('Select and copy');
        }
        if (window.gtag) window.gtag('event', 'mac_install_command_copy');
      });
    });
    // A click on the dimmed backdrop closes it.
    macGuide.addEventListener('click', function (event) {
      if (event.target === macGuide) macGuide.close();
    });
  }

  var quickImage = document.querySelector('#quick-demo img');
  var motionButton = document.querySelector('#quick-demo .motion-toggle');
  if (quickImage && motionButton) {
    var still = quickImage.getAttribute('src');
    var motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
    var animating;
    function setMotion(on) {
      animating = on;
      quickImage.src = on ? quickImage.dataset.animation : still;
      motionButton.textContent = on ? 'Stop animation' : 'Play animation';
    }
    setMotion(!motionPreference.matches);
    motionButton.hidden = false;
    motionButton.addEventListener('click', function () { setMotion(!animating); });
    motionPreference.addEventListener('change', function (event) { setMotion(!event.matches); });
  }

  var demo = document.querySelector('#demo video');
  if (demo) {
    demo.addEventListener('playing', function () {
      if (window.gtag) window.gtag('event', 'demo_start');
    }, { once: true });
  }

  each('#dl-primary, a[data-asset]', function (link) {
    link.addEventListener('click', function () {
      if (!window.gtag || !link.pathname.startsWith('/mattgauzza/gauzzaDocs/releases/download/')) return;
      var format = link.getAttribute('data-asset') || plat.asset;
      window.gtag('event', 'installer_click', {
        installer_format: format,
        installer_platform: { win: 'windows', mac: 'macos', appimage: 'linux', deb: 'linux' }[format],
        release_version: version
      });
    });
  });

  each('.media .play', function (playButton) {
    var video = playButton.parentElement.querySelector('video');
    if (!video) return;
    playButton.hidden = !video.paused;
    playButton.addEventListener('click', function () {
      video.play().catch(function () { video.focus(); });
    });
    video.addEventListener('play', function () {
      if (document.activeElement === playButton) video.focus();
      playButton.hidden = true;
    });
    video.addEventListener('ended', function () { playButton.hidden = false; });
  });

  // ---------- outline ----------

  var links = Array.prototype.slice.call(document.querySelectorAll('.outline a[href^="#"]'));
  if ('IntersectionObserver' in window && links.length) {
    var byId = {};
    links.forEach(function (a) { byId[a.getAttribute('href').slice(1)] = a; });

    var setActive = function (id) {
      links.forEach(function (a) { a.removeAttribute('aria-current'); });
      if (byId[id]) byId[id].setAttribute('aria-current', 'true');
    };

    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) setActive(entry.target.id);
      });
    }, { rootMargin: '-30% 0px -65% 0px' });

    Object.keys(byId).forEach(function (id) {
      var el = document.getElementById(id);
      if (el) observer.observe(el);
    });
  }
})();
