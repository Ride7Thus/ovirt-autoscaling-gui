/*
 * oVirt WebAdmin UI plugin "AutoscalingPlugin".
 *
 * Adds Compute -> Autoscaling, the last item of the menu: WebAdmin inserts a
 * secondary menu item at the index `priority`, an index past the end appends.
 * The page itself is served by the ovirt-autoscaling-ui container behind
 * Apache (same origin as the engine) and receives the SSO token of the
 * logged-in user through postMessage:
 *
 *   UI iframe  --{type: 'autoscaling-ui:ready'}-->            WebAdmin -> MessageReceived
 *   UI iframe  <--{type: 'autoscaling-ui:token', token, ...}-- plugin
 *   UI iframe  --{type: 'autoscaling-ui:open', place, path, hash}--> WebAdmin -> MessageReceived
 *
 * `place` is a history token of WebAdmin. With `path` it is the place of another UI plugin
 * whose page is on this origin too: once it is loaded, `hash` opens an object in it.
 *
 * Plain ES5 on purpose: it runs inside WebAdmin without a build step.
 */
(function () {
  'use strict';

  var api = parent.pluginApi('AutoscalingPlugin');
  var conf = api.configObject() || {};
  var uiUrl = conf.uiUrl || '/ovirt-autoscaling-ui/?embedded=1';
  var containerId = conf.menuContainerId || 'compute';
  var label = conf.menuLabel || 'Autoscaling';
  var priority = typeof conf.menuPriority === 'number' ? conf.menuPriority : 1000;

  function engineOrigin() {
    try {
      return parent.location.origin || (parent.location.protocol + '//' + parent.location.host);
    } catch (e) {
      return '';
    }
  }

  function absoluteUrl(url) {
    if (/^https?:\/\//.test(url)) return url;
    return engineOrigin() + (url.charAt(0) === '/' ? '' : '/') + url;
  }

  function originOf(url) {
    var m = /^(https?:\/\/[^/]+)/.exec(absoluteUrl(url));
    return m ? m[1] : engineOrigin();
  }

  var uiOrigin = originOf(uiUrl);
  var allowed = (conf.allowedMessageOrigins && conf.allowedMessageOrigins.length)
    ? conf.allowedMessageOrigins
    : [uiOrigin];

  api.options({ allowedMessageOrigins: allowed });

  function isAllowed(origin) {
    for (var i = 0; i < allowed.length; i++) {
      if (allowed[i] === '*' || allowed[i] === origin) return true;
    }
    return false;
  }

  function sendToken(target) {
    if (!target || !target.postMessage) return;
    target.postMessage({
      type: 'autoscaling-ui:token',
      token: api.ssoToken(),
      locale: api.currentLocale ? api.currentLocale() : 'en_US',
      engineBaseUrl: api.engineBaseUrl ? api.engineBaseUrl() : ''
    }, isAllowed('*') ? '*' : uiOrigin);
  }

  var opening;

  // the frame of the UI is gone once another place is shown, this one stays
  function open(msg) {
    if (typeof msg.place !== 'string' || !msg.place) return;
    clearInterval(opening);
    parent.location.hash = '#' + msg.place;
    if (typeof msg.path !== 'string' || typeof msg.hash !== 'string' || msg.hash.indexOf('#/') !== 0) return;
    var left = 150; // tries, 100 ms apart
    opening = setInterval(function () {
      var frames = parent.document.getElementsByTagName('iframe');
      for (var i = 0; i < frames.length; i++) {
        try {
          var w = frames[i].contentWindow;
          if (w.location.pathname === msg.path && w.document.readyState === 'complete') {
            w.location.hash = msg.hash;
            left = 0;
            break;
          }
        } catch (e) { /* a page of another origin */ }
      }
      if (--left <= 0) clearInterval(opening);
    }, 100);
  }

  api.register({
    UiInit: function () {
      var sep = uiUrl.indexOf('?') >= 0 ? '&' : '?';
      var locale = api.currentLocale ? api.currentLocale() : 'en_US';
      api.addSecondaryMenuPlace(containerId, label, 'autoscaling', absoluteUrl(uiUrl + sep + 'locale=' + encodeURIComponent(locale)), {
        priority: priority
      });
    },

    MessageReceived: function (data, sourceWindow) {
      var msg = data;
      if (typeof msg === 'string') {
        try { msg = JSON.parse(msg); } catch (e) { return; }
      }
      if (msg && (msg.type === 'autoscaling-ui:ready' || msg.type === 'autoscaling-ui:token-request')) {
        sendToken(sourceWindow);
      } else if (msg && msg.type === 'autoscaling-ui:open') {
        open(msg);
      }
    }
  });

  api.ready();
})();
