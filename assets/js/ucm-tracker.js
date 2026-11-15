/* UCM TRACKER: Gate 1B behavioural events for Plausible
 *
 * Brief: nova-rapid docs/sessions/2026-11-13-platform-ucm-tracker.md
 * One file, byte-identical everywhere it ships (check with sha256):
 *   rapid-astro-base  public/assets/ucm-tracker.js  (loaded beside analytics.js)
 *   Nova-Core         assets/js/ucm-tracker.js      (enqueued after tracking.js)
 *   novastrategic.co  public/assets/ucm-tracker.js  (pilot)
 *
 * Sends the 15 seeded ucm_* goals straight to window.plausible. It never calls
 * zaraz.track() or Nova Core's track(), so nothing reaches Cloudflare Zaraz or
 * GA4. Existing events stay with analytics.js / tracking.js, untouched.
 *
 * - navigator.webdriver: nothing is sent. Nothing arms until the page is visible.
 * - Each goal fires at most once per browser session ("ucm_fired_<goal>" in
 *   sessionStorage, in-memory fallback). Rates count visits, not events.
 * - Passive goals (dwell and viewport) go with interactive: false, so they do
 *   not change bounce rate.
 * - page_type follows the engine's V-5 rules (classifyTier1) on this page's
 *   header navigation; <body data-ucm-page-type="..."> overrides it.
 * - booking_flow: "form:<name>" for on-page forms, "booking:<name>" for external
 *   booking links and in-page triggers of a booking embed (G1, D-c rulings).
 * - Clicking into a booking iframe (TidyCal, Calendly, Cal.com, HubSpot Meetings)
 *   moves focus out of the page: a window blur while the page is still visible,
 *   with the iframe as document.activeElement, is a booking start (D-f ruling).
 * - Newsletter and download forms are not enquiries: their success sends
 *   ucm_micro_intent { kind: "form_micro" } (D-d ruling).
 * - ucm_audience_route (home -> money) and ucm_content_to_offer (resource ->
 *   money or contact) come from clicks inside main (D-e ruling).
 * - v1.1 (REM-01, spec addendum v8.1): every event carries tracker_version; the
 *   older forks' success signals count too (rapid:sent on the form, and
 *   rapid:track { event: "Form Fill" }); .nova-cta-primary is a CTA.
 * Debug: localStorage.analytics_debug = "1" logs every event to the console.
 */
(function (window, document) {
  'use strict';

  var TRACKER_VERSION = '1.1';

  /* ---------- V-5 page types: a port of engine src/sources/tier1.ts ---------- */
  var V5_CONTACT = /^\/(contact|contact-us|get-in-touch|enquire|inquire)(\/|$)/i;
  var V5_ABOUT = /^\/(about|about-us|our-story|our-team|who-we-are|meet-the-team)(\/|$)/i;
  var V5_OTHER = /^\/(privacy|privacy-policy|privacy-policy-2|terms|terms-of-use|terms-conditions|terms-and-conditions|refunds-and-shipping|disclaimer|cookie-policy|thank-you|thanks|confirmation|cart|checkout|my-account|login|wp-admin|404|search|category|tag|author)(\/|$)/i;
  var V5_RESOURCE = /^\/(blog|articles?|news|insights|resources|podcasts?|case-studies|success-stories|guides|books)(\/|$)/i;
  var FILE = /\.(pdf|jpe?g|png|gif|svg|webp|zip|docx?|xlsx?)$/i;
  var PAGE_TYPES = ['home', 'money', 'about', 'contact', 'resource', 'other'];

  function pathOf(href) {
    try { return new URL(href).pathname; } catch (e) { return ''; }
  }
  function normPath(href) {
    return pathOf(href).replace(/\/+$/, '') || '/';
  }

  /** The engine's classifyTier1 money rule: first 5 qualifying nav pages (else internal links). */
  function moneyPages(homeUrl, navHrefs, internalHrefs) {
    var homePath = normPath(homeUrl);
    var source = (navHrefs.length ? navHrefs : internalHrefs).filter(function (h) {
      var p = pathOf(h);
      return p && !FILE.test(p);
    });
    var money = [];
    for (var i = 0; i < source.length && money.length < 5; i++) {
      var h = source[i];
      var p = pathOf(h);
      if (normPath(h) === homePath || V5_ABOUT.test(p) || V5_CONTACT.test(p) || V5_OTHER.test(p) || V5_RESOURCE.test(p)) continue;
      if (money.indexOf(h) === -1) money.push(h);
    }
    return money;
  }

  /** Same as engine pageTypeFor(); both are tested against the shared fixture v5-page-types.json. */
  function pageTypeFor(pageUrl, homeUrl, navHrefs, internalHrefs) {
    var raw = pathOf(pageUrl);
    if (!raw) return 'other';
    var path = normPath(pageUrl);
    if (path === normPath(homeUrl)) return 'home';
    if (V5_CONTACT.test(raw)) return 'contact';
    if (V5_ABOUT.test(raw)) return 'about';
    if (V5_RESOURCE.test(raw)) return 'resource';
    if (V5_OTHER.test(raw) || FILE.test(raw)) return 'other';
    var money = moneyPages(homeUrl, navHrefs, internalHrefs || []);
    for (var i = 0; i < money.length; i++) if (normPath(money[i]) === path) return 'money';
    return 'other';
  }

  /* ---------- Rules from the brief ---------- */
  var T = {
    viewRatio: 0.4,
    proofMs: 2500,
    methodMs: 3000,
    bioMs: 2500,
    aboutPageMs: 5000,
    objectionMs: 3000,
    firstActionScroll: 25,
    satisfiedMs: 15000, satisfiedScroll: 25,
    engagedMs: 45000, engagedScroll: 50,
    strongMs: 90000, strongScroll: 75
  };
  var SECTION = {
    proof: /proof|testimonial|case\s*stud|client\s*result|pbi\s*snapshot|review/i,
    method: /method|process|how\s*it\s*works|framework|smarter|solution|deliver/i,
    objection: /faq|frequently\s*asked|pricing|investment|cost|question/i,
    bio: /bio|founder|team|who\s*we\s*are|about/i
  };
  var UI_TOGGLE = /^(toggle|menu|close|search|dropdown)\b/i;
  var NAV_TOGGLE = /toggle|menu|dropdown|nav/i;
  var BOOKING_HREF = /(calendly\.com|cal\.com\/|tidycal\.com|meetings\.hubspot\.com|hubspot\.com\/meetings)/i;
  var ASSET_TEXT = /\b(calculator|quiz|diagnostic|assessment|watch video|play video|interactive)\b/i;
  var NOT_ENQUIRY_FORM = /search|login|log-in|signin|sign-in|password|comment|coupon|cart|checkout/i;
  var MICRO_FORM = /newsletter|subscribe|sign-?up|download|gated|resource|lead-?magnet/i;
  var BOOK_ANCHOR = /#book/i;
  var FORM_FILL = /^form fill$/i;
  var AUDIENCE_LABEL = /audience|who|industry|industries|sector|service|services|solution|solutions|segment|path/i;
  var CONTAINER_TAGS = { SECTION: 1, DIV: 1, ARTICLE: 1, ASIDE: 1, MAIN: 1 };

  /* ---------- Small DOM helpers (no selector engine needed) ---------- */
  function tagOf(el) { return el && el.tagName ? String(el.tagName).toUpperCase() : ''; }
  function attr(el, name) { return el && el.getAttribute ? el.getAttribute(name) : null; }
  function classes(el) {
    var c = el && (typeof el.className === 'string' ? el.className : attr(el, 'class'));
    return ' ' + (c || '') + ' ';
  }
  function hasClass(el, name) { return classes(el).indexOf(' ' + name + ' ') !== -1; }
  function classHas(el, fragment) { return classes(el).indexOf(fragment) !== -1; }
  function parentOf(el) { return el ? (el.parentElement || null) : null; }
  function closest(el, test) {
    for (var n = el; n; n = parentOf(n)) if (test(n)) return n;
    return null;
  }
  function clean(text) { return String(text || '').replace(/\s+/g, ' ').trim(); }
  function labelOf(el) { return clean(attr(el, 'aria-label') || (el && el.textContent)); }
  function slug(text) {
    return clean(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'form';
  }
  function inChrome(el) {
    return !!closest(el, function (n) {
      var t = tagOf(n);
      var role = attr(n, 'role');
      return t === 'HEADER' || t === 'NAV' || t === 'FOOTER' || role === 'navigation' || role === 'banner' || role === 'contentinfo';
    });
  }

  /* ---------- The tracker ---------- */
  function createTracker(win, doc) {
    var mem = {};
    var debug = false;
    try { debug = win.localStorage.getItem('analytics_debug') === '1'; } catch (e) { /* storage blocked */ }

    function sessionGet(key) {
      try { var v = win.sessionStorage.getItem(key); if (v !== null) return v; } catch (e) { /* blocked */ }
      return Object.prototype.hasOwnProperty.call(mem, key) ? mem[key] : null;
    }
    function sessionSet(key, value) {
      mem[key] = value;
      try { win.sessionStorage.setItem(key, value); } catch (e) { /* in-memory fallback */ }
    }

    var hasMain = false;
    var pageType = 'other';
    var linkCache = { nav: [], internal: [] };
    var bookingEmbed = null;
    var mainSections = [];

    function links() {
      var origin = win.location.origin;
      var all = Array.prototype.slice.call(doc.querySelectorAll('a[href]'));
      var internal = [];
      var headerNav = [];
      var anyNav = [];
      all.forEach(function (a) {
        var u;
        try { u = new URL(attr(a, 'href'), win.location.href); } catch (e) { return; }
        if (!/^https?:$/.test(u.protocol) || u.origin !== origin) return;
        var href = u.origin + u.pathname;
        internal.push(href);
        var nav = closest(a, function (n) { return tagOf(n) === 'NAV'; });
        if (nav) {
          anyNav.push(href);
          if (closest(nav, function (n) { return tagOf(n) === 'HEADER'; })) headerNav.push(href);
        }
      });
      return { nav: headerNav.length ? headerNav : anyNav, internal: internal };
    }

    function detectPageType() {
      var override = doc.body ? clean(attr(doc.body, 'data-ucm-page-type')).toLowerCase() : '';
      if (PAGE_TYPES.indexOf(override) !== -1) return override;
      return pageTypeFor(win.location.href, win.location.origin + '/', linkCache.nav, linkCache.internal);
    }

    /** D-c: a booking calendar embedded on this page (TidyCal or Calendly), whose in-page triggers count as booking starts. */
    function detectBookingEmbed() {
      var found = Array.prototype.slice.call(doc.querySelectorAll('.tidycal-embed, .calendly-inline-widget, iframe'));
      for (var i = 0; i < found.length; i++) {
        var el = found[i];
        var src = attr(el, 'src') || attr(el, 'data-url') || '';
        if (hasClass(el, 'tidycal-embed') || /tidycal\.com/i.test(src)) return 'tidycal';
        if (hasClass(el, 'calendly-inline-widget') || /calendly\.com/i.test(src)) return 'calendly';
      }
      return null;
    }

    /** D-f: which booking tool an iframe belongs to, or null if it isn't one. */
    function bookingIframeName(frame) {
      if (tagOf(frame) !== 'IFRAME') return null;
      var tagged = closest(frame, function (n) { return attr(n, 'data-ucm-booking') !== null; });
      if (tagged && clean(attr(tagged, 'data-ucm-booking'))) return slug(attr(tagged, 'data-ucm-booking'));
      var src = attr(frame, 'src') || '';
      if (/tidycal\.com/i.test(src) || closest(frame, function (n) { return hasClass(n, 'tidycal-embed'); })) return 'tidycal';
      if (/calendly\.com/i.test(src) || closest(frame, function (n) { return hasClass(n, 'calendly-inline-widget'); })) return 'calendly';
      if (/(^|[\/.])cal\.com\//i.test(src)) return 'cal-com';
      if (/hubspot\.com\/meetings|meetings\.hubspot\.com/i.test(src)) return 'hubspot';
      return null;
    }
    /** D-f: the page lost focus to a booking iframe while still visible, i.e. the visitor clicked into the calendar. */
    function onWindowBlur() {
      if (doc.visibilityState === 'hidden') return;
      var name = bookingIframeName(doc.activeElement);
      if (!name) return;
      sessionSet('ucm_flag_booking_nav', '1');
      sendUcm('ucm_enquiry_start', { booking_flow: 'booking:' + name });
    }

    /** D-e: the labelled or <section> blocks of the main content, in document order (1-based index). */
    function sectionInfo(el) {
      var sec = closest(el, function (n) { return mainSections.indexOf(n) !== -1; });
      if (!sec) return { index: 0, label: '' };
      return {
        index: mainSections.indexOf(sec) + 1,
        label: clean(attr(sec, 'data-ucm-section') || attr(sec, 'data-screen-label') || attr(sec, 'data-name'))
      };
    }

    /** The only sender. window.plausible only: never Zaraz, never Nova Core's track(). */
    function sendUcm(goal, props, options) {
      if (sessionGet('ucm_fired_' + goal) === '1') return false;
      sessionSet('ucm_fired_' + goal, '1');
      var p = { page_type: pageType, tracker_version: TRACKER_VERSION };
      for (var k in props || {}) if (Object.prototype.hasOwnProperty.call(props, k)) p[k] = props[k];
      var payload = options && options.passive ? { props: p, interactive: false } : { props: p };
      if (debug && win.console) win.console.log('📊 UCM', goal, payload);
      if (typeof win.plausible === 'function') win.plausible(goal, payload);
      return true;
    }

    /* ----- Clicks ----- */
    function isActionable(n) {
      var t = tagOf(n);
      return (t === 'A' && attr(n, 'href') !== null) || t === 'BUTTON' || t === 'SUMMARY' ||
        (t === 'INPUT' && /^(submit|button)$/i.test(attr(n, 'type') || '')) || attr(n, 'role') === 'button' ||
        attr(n, 'data-click') !== null || attr(n, 'data-ucm-cta') !== null || attr(n, 'data-ucm-asset') !== null ||
        attr(n, 'data-ucm-booking') !== null || attr(n, 'aria-expanded') !== null ||
        hasClass(n, 'btn') || hasClass(n, 'nova-cta-primary') || classHas(n, 'brxe-button') || hasClass(n, 'rs-faq-q');
    }

    function bookingName(a) {
      var tagged = closest(a, function (n) { return attr(n, 'data-ucm-booking') !== null; });
      if (tagged && clean(attr(tagged, 'data-ucm-booking'))) return slug(attr(tagged, 'data-ucm-booking'));
      var href = attr(a, 'href') || '';
      if (/calendly\.com/i.test(href)) return 'calendly';
      if (/cal\.com\//i.test(href)) return 'cal-com';
      if (/tidycal\.com/i.test(href)) return 'tidycal';
      if (/hubspot\.com/i.test(href)) return 'hubspot';
      try { return slug(new URL(href, win.location.href).hostname); } catch (e) { return 'external'; }
    }

    /** Which goals a click earns (pure: no sending). Returns [{ goal, props }]. */
    function classifyClick(target) {
      var el = closest(target, isActionable);
      if (!el) return [];
      var out = [];
      var chrome = inChrome(el);
      var inMain = !chrome && (!hasMain || !!closest(el, function (n) { return tagOf(n) === 'MAIN' || attr(n, 'role') === 'main'; }));
      var label = labelOf(el);
      var href = tagOf(el) === 'A' ? attr(el, 'href') || '' : '';
      var external = false;
      var hrefPath = '';
      if (href) {
        try {
          var u = new URL(href, win.location.href);
          external = /^https?:$/.test(u.protocol) && u.origin !== win.location.origin;
          hrefPath = u.pathname;
        } catch (e) { /* not a URL */ }
      }
      var ctaStyled = hasClass(el, 'btn') || hasClass(el, 'nova-cta-primary') || classHas(el, 'brxe-button') || attr(el, 'data-click') !== null || attr(el, 'data-ucm-cta') !== null;

      if (inMain) out.push({ goal: 'ucm_first_action' });

      var embedTrigger = !!bookingEmbed && href.charAt(0) === '#' && BOOK_ANCHOR.test(href);
      var booking = !!closest(el, function (n) { return attr(n, 'data-ucm-booking') !== null; }) ||
        (href && BOOKING_HREF.test(href)) || (pageType === 'contact' && external && ctaStyled) || embedTrigger;
      if (booking) {
        var bname = embedTrigger && !closest(el, function (n) { return attr(n, 'data-ucm-booking') !== null; }) ? bookingEmbed : bookingName(el);
        out.push({ goal: 'ucm_enquiry_start', props: { booking_flow: 'booking:' + bname }, booking: true });
      }

      // D-e: journeys from home into a money page, and from content into an offer.
      if (inMain && href && href.charAt(0) !== '#' && !external && (pageType === 'home' || pageType === 'resource')) {
        var target = null;
        try { target = new URL(href, win.location.href); } catch (e) { target = null; }
        if (target && /^https?:$/.test(target.protocol) && target.origin === win.location.origin &&
            normPath(target.href) !== normPath(win.location.href)) {
          var targetType = pageTypeFor(target.origin + target.pathname, win.location.origin + '/', linkCache.nav, linkCache.internal);
          if (pageType === 'home' && targetType === 'money') {
            var info = sectionInfo(el);
            var tagged = !!closest(el, function (n) { return attr(n, 'data-ucm-audience-route') !== null; });
            if (tagged || info.index > 1 || AUDIENCE_LABEL.test(info.label)) {
              out.push({ goal: 'ucm_audience_route', props: { page: target.pathname } });
            }
          }
          if (pageType === 'resource' && (targetType === 'money' || targetType === 'contact')) {
            out.push({ goal: 'ucm_content_to_offer', props: { page: target.pathname } });
          }
        }
      }

      if (/^(tel|mailto):/i.test(href) || /resource/i.test(attr(el, 'data-click') || '') || /\.pdf$/i.test(hrefPath)) {
        out.push({ goal: 'ucm_micro_intent' });
      }

      if (ctaStyled && !chrome && !UI_TOGGLE.test(label)) out.push({ goal: 'ucm_cta_click' });

      var faq = tagOf(el) === 'SUMMARY' || !!closest(el, function (n) { return tagOf(n) === 'DETAILS' || classHas(n, 'brxe-accordion'); }) ||
        hasClass(el, 'rs-faq-q') || attr(el, 'aria-expanded') !== null;
      if (faq && inMain && !NAV_TOGGLE.test(label)) out.push({ goal: 'ucm_objection_resolve' });

      if (closest(el, function (n) { return attr(n, 'data-ucm-asset') !== null; }) || ASSET_TEXT.test(label)) {
        out.push({ goal: 'ucm_strong_engagement' });
      }
      return out;
    }

    function onClick(e) {
      classifyClick(e.target).forEach(function (hit) {
        var sent = sendUcm(hit.goal, hit.props);
        if (hit.booking) sessionSet('ucm_flag_booking_nav', '1');
        return sent;
      });
    }

    /* ----- Forms (G1) ----- */
    function formNameOf(form) {
      return slug(attr(form, 'data-form-name') || attr(form, 'data-rapid-form') || attr(form, 'aria-label') ||
        attr(form, 'name') || form.id || 'form');
    }
    function isEnquiryForm(form) {
      if (!form || attr(form, 'role') === 'search') return false;
      var identity = [attr(form, 'id'), attr(form, 'name'), attr(form, 'class'), attr(form, 'action'), attr(form, 'data-form-name')].join(' ');
      return !NOT_ENQUIRY_FORM.test(identity);
    }
    /**
     * D-d: "micro" for newsletter and download forms, else "enquiry". Nova Core's own classification wins
     * (novaCoreConfig.formMap by identifier, then data-form-type); then Rapid's data-rapid-form; then names.
     */
    function formKind(form, identifier) {
      var map = (win.novaCoreConfig && win.novaCoreConfig.formMap) || {};
      var mapped = identifier && map[identifier] ? String(map[identifier].type || '') : '';
      var typed = closest(form, function (n) { return attr(n, 'data-form-type') !== null; });
      var type = mapped || (typed ? attr(typed, 'data-form-type') : '') || attr(form, 'data-rapid-form') || '';
      if (type) return MICRO_FORM.test(type) ? 'micro' : 'enquiry';
      var identity = [attr(form, 'data-form-name'), attr(form, 'aria-label'), attr(form, 'name'), attr(form, 'id'), attr(form, 'class')].join(' ');
      return MICRO_FORM.test(identity) ? 'micro' : 'enquiry';
    }
    function onFocusIn(e) {
      var t = e.target;
      var tag = tagOf(t);
      if (tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') return;
      if (tag === 'INPUT' && /^(hidden|submit|button|reset)$/i.test(attr(t, 'type') || '')) return;
      var form = closest(t, function (n) { return tagOf(n) === 'FORM'; });
      if (!isEnquiryForm(form) || formKind(form, null) === 'micro') return;
      var flow = 'form:' + formNameOf(form);
      if (sendUcm('ucm_enquiry_start', { booking_flow: flow })) sessionSet('ucm_flag_form_flow', flow);
    }
    function submitSuccess(name, formEl, identifier) {
      if (formEl && !isEnquiryForm(formEl)) return;
      if ((formEl || identifier) && formKind(formEl, identifier) === 'micro') {
        sendUcm('ucm_micro_intent', { kind: 'form_micro' });
        return;
      }
      if (!formEl && !identifier && MICRO_FORM.test(String(name || ''))) {
        sendUcm('ucm_micro_intent', { kind: 'form_micro' });
        return;
      }
      var flow = 'form:' + slug(name);
      sessionSet('ucm_flag_submitted', '1');
      sendUcm('ucm_enquiry_submit', { booking_flow: flow });
    }
    function onLeave() {
      var flow = sessionGet('ucm_flag_form_flow');
      if (!flow || flow.indexOf('form:') !== 0) return;
      if (sessionGet('ucm_flag_submitted') === '1' || sessionGet('ucm_flag_booking_nav') === '1') return;
      sendUcm('ucm_form_abandon', { booking_flow: flow });
    }

    function wireFormSuccess() {
      // Rapid: rapid-forms.ts dispatches this after the server accepts the submission.
      doc.addEventListener('rapid:form-success', function (ev) {
        var formEl = ev && ev.target && tagOf(ev.target) === 'FORM' ? ev.target : null;
        submitSuccess((ev && ev.detail && ev.detail.name) || 'form', formEl, null);
      });
      // Older Rapid forks: rapid:sent on the form (no detail), and rapid:track { event: "Form Fill" } on the document.
      doc.addEventListener('rapid:sent', function (ev) {
        var formEl = ev && ev.target && tagOf(ev.target) === 'FORM' ? ev.target : null;
        submitSuccess(formEl ? formNameOf(formEl) : 'form', formEl, null);
      });
      doc.addEventListener('rapid:track', function (ev) {
        var d = (ev && ev.detail) || {};
        if (!FORM_FILL.test(String(d.event || ''))) return;
        submitSuccess((d.props && d.props.name) || 'form', null, null);
      });
      // WordPress, the same success signals Nova Core's tracking.js uses.
      doc.addEventListener('bricks/form/success', function (ev) {
        var id = ev && ev.detail && ev.detail.elementId;
        var formEl = id && doc.querySelector ? doc.querySelector('[data-element-id="' + id + '"]') : null;
        submitSuccess(formEl ? formNameOf(formEl) : 'bricks-' + (id || 'form'), formEl, 'bricks-' + (id || 'unknown'));
      });
      if (!win.jQuery) return;
      win.jQuery(doc).on('fluentform_submission_success', function (e, details) {
        var formEl = details && details.form ? (details.form.get ? details.form.get(0) : details.form) : null;
        var ffId = formEl ? attr(formEl, 'data-form_id') : null;
        submitSuccess(formEl ? formNameOf(formEl) : 'fluent-form', formEl, 'ff-' + (ffId || 'unknown'));
      });
      win.jQuery(doc).on('wpformsAjaxSubmitSuccess', function (e) {
        var formEl = e && e.target ? closest(e.target, function (n) { return tagOf(n) === 'FORM'; }) : null;
        var wpId = formEl ? attr(formEl, 'data-formid') : null;
        submitSuccess(formEl ? formNameOf(formEl) : 'wpforms', formEl, 'wpforms-' + (wpId || 'unknown'));
      });
      win.jQuery(doc).on('gform_confirmation_loaded', function (e, formId) {
        var formEl = doc.getElementById ? doc.getElementById('gform_' + formId) : null;
        submitSuccess('gform-' + formId, formEl, 'gform-' + formId);
      });
    }

    /* ----- Sections in view ----- */
    function sectionGoal(el) {
      var label = clean(attr(el, 'data-ucm-section') || attr(el, 'data-screen-label') || attr(el, 'data-name'));
      var faqBlock = hasClass(el, 'rs-faq-list') || hasClass(el, 'rs-faq-item') || classHas(el, 'brxe-accordion') || tagOf(el) === 'DETAILS';
      if (SECTION.proof.test(label)) return { goal: 'ucm_proof_view', ms: T.proofMs };
      if (SECTION.method.test(label) && (pageType === 'money' || pageType === 'about')) return { goal: 'ucm_method_explore', ms: T.methodMs };
      if (faqBlock || SECTION.objection.test(label)) return { goal: 'ucm_objection_resolve', ms: T.objectionMs };
      if (SECTION.bio.test(label)) return { goal: 'ucm_entity_verify', ms: T.bioMs };
      return null;
    }
    function sectionElements() {
      var list = Array.prototype.slice.call(doc.querySelectorAll(
        '[data-ucm-section], [data-screen-label], [data-name], .rs-faq-list, .brxe-accordion, .brxe-accordion-nested, details'
      ));
      return list.filter(function (el) {
        if (attr(el, 'data-ucm-section') === null && attr(el, 'data-screen-label') === null && attr(el, 'data-name') !== null) {
          // Bricks also puts data-name on form fields: only containers count as sections.
          if (!CONTAINER_TAGS[tagOf(el)] || closest(el, function (n) { return tagOf(n) === 'FORM'; })) return false;
        }
        return !inChrome(el);
      });
    }
    function observeSections() {
      if (typeof win.IntersectionObserver !== 'function') return;
      var timers = [];
      var targets = [];
      sectionElements().forEach(function (el) {
        var g = sectionGoal(el);
        if (g) targets.push({ el: el, goal: g });
      });
      if (!targets.length) return;
      var io = new win.IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          for (var i = 0; i < targets.length; i++) {
            if (targets[i].el !== entry.target) continue;
            var t = targets[i];
            if (entry.isIntersecting && entry.intersectionRatio >= T.viewRatio && doc.visibilityState !== 'hidden') {
              if (!timers[i]) timers[i] = win.setTimeout(function () { sendUcm(t.goal.goal, null, { passive: true }); }, t.goal.ms);
            } else if (timers[i]) {
              win.clearTimeout(timers[i]);
              timers[i] = null;
            }
          }
        });
      }, { threshold: [0, T.viewRatio, 1] });
      targets.forEach(function (t) { io.observe(t.el); });
    }

    /* ----- Visible time and scroll depth ----- */
    var visibleMs = 0;
    var lastTick = null;
    var maxScroll = 0;
    function scrollPercent() {
      var de = doc.documentElement || {};
      var height = Math.max(de.scrollHeight || 0, (doc.body && doc.body.scrollHeight) || 0);
      if (!height) return 0;
      var seen = (win.scrollY || win.pageYOffset || 0) + (win.innerHeight || 0);
      return Math.min(100, Math.round((seen / height) * 100));
    }
    function evaluate() {
      if (maxScroll >= T.firstActionScroll) sendUcm('ucm_first_action');
      if (visibleMs >= T.satisfiedMs && maxScroll >= T.satisfiedScroll) sendUcm('ucm_satisfied_dwell', null, { passive: true });
      if (visibleMs >= T.engagedMs && maxScroll >= T.engagedScroll) sendUcm('ucm_engaged_read', null, { passive: true });
      if (visibleMs >= T.strongMs && maxScroll >= T.strongScroll) sendUcm('ucm_strong_engagement', null, { passive: true });
      if (pageType === 'about' && visibleMs >= T.aboutPageMs) sendUcm('ucm_entity_verify', null, { passive: true });
    }
    function tick() {
      var now = Date.now();
      if (doc.visibilityState !== 'hidden' && lastTick !== null) visibleMs += now - lastTick;
      lastTick = doc.visibilityState !== 'hidden' ? now : null;
      evaluate();
    }
    function onScroll() {
      maxScroll = Math.max(maxScroll, scrollPercent());
      evaluate();
    }
    function onVisibility() {
      tick();
      if (doc.visibilityState === 'hidden') onLeave();
    }

    function start() {
      hasMain = doc.querySelectorAll('main, [role="main"]').length > 0;
      linkCache = links();
      pageType = detectPageType();
      bookingEmbed = detectBookingEmbed();
      mainSections = Array.prototype.slice.call(doc.querySelectorAll('section, [data-screen-label], [data-ucm-section]')).filter(function (n) {
        return !inChrome(n) && (!hasMain || !!closest(n, function (m) { return tagOf(m) === 'MAIN' || attr(m, 'role') === 'main'; }));
      });
      lastTick = Date.now();
      maxScroll = scrollPercent();
      doc.addEventListener('click', onClick, true);
      doc.addEventListener('focusin', onFocusIn, true);
      doc.addEventListener('visibilitychange', onVisibility);
      win.addEventListener('scroll', onScroll, { passive: true });
      win.addEventListener('pagehide', onLeave);
      win.addEventListener('blur', onWindowBlur);
      doc.addEventListener('play', function (e) {
        if (!inChrome(e.target)) sendUcm('ucm_strong_engagement');
      }, true);
      wireFormSuccess();
      observeSections();
      win.setInterval(tick, 1000);
      evaluate();
    }

    return {
      version: TRACKER_VERSION,
      start: start,
      sendUcm: sendUcm,
      classifyClick: classifyClick,
      sectionGoal: sectionGoal,
      sectionElements: sectionElements,
      formNameOf: formNameOf,
      isEnquiryForm: isEnquiryForm,
      formKind: formKind,
      bookingEmbed: function () { return bookingEmbed; },
      bookingIframeName: bookingIframeName,
      pageType: function () { return pageType; },
      setPageType: function (t) { pageType = t; },
      onFocusIn: onFocusIn,
      onLeave: onLeave,
      submitSuccess: submitSuccess,
      tick: tick,
      onScroll: onScroll
    };
  }

  // Tests load this file with window.__UCM_TEST__ set and drive the pieces directly.
  if (window.__UCM_TEST__) {
    window.__ucmTracker = { createTracker: createTracker, pageTypeFor: pageTypeFor, moneyPages: moneyPages, T: T };
    return;
  }

  // Honest automation (headless browsers, crawlers) identifies itself here: send nothing.
  if (window.navigator && window.navigator.webdriver) return;

  function boot() {
    var tracker = createTracker(window, document);
    if (document.visibilityState === 'visible' || document.visibilityState === undefined) {
      tracker.start();
    } else {
      document.addEventListener('visibilitychange', function onVis() {
        if (document.visibilityState !== 'visible') return;
        document.removeEventListener('visibilitychange', onVis);
        tracker.start();
      });
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window, document);
