#!/usr/bin/env node
// make-wrapper.js - generate a QML-only Sailfish OS web-wrapper app from a small JSON config.
//
// Usage: node make-wrapper.js <config.json> [--out DIR] [--rpm]
//   --out DIR  output directory (default: ./build/<id>)
//   --rpm      also build a noarch RPM with rpmbuild (result in DIR/rpmbuild/RPMS/noarch/)
//
// Config (see examples/):
//   id          lowercase letters/digits; the app is called harbour-<id>          (required)
//   title       launcher name                                                     (required)
//   url         start page                                                        (required)
//   domains     sites that open inside the app; other links go to the browser     (required)
//   color       icon colour, "#rrggbb"                                            (required)
//   ua          "mobile" | "desktop" | a full user-agent string    (default "mobile")
//   version     package version                                    (default "1.0.0")
//   summary     one-line package description
//   permissions Sailjail permissions (default Internet, WebView, Audio, Pictures, Videos, Downloads)
//   sandbox     false to run without Sailjail                      (default true)
//   theme       "dark" (default), "light" or "system": request the site's dark/light
//               colour scheme (prefers-color-scheme). "system" leaves it to the engine
//   prefs       extra Gecko prefs { "name": value }, merged over DEFAULT_PREFS and the
//               theme prefs; set one to null to leave the engine's own value
//   zoom        page zoom, e.g. 1.25 for 125%                       (default 1)
//   keepalive   minutes: while the app is in the background, reload the page this often
//               so the site's idle logout timer restarts      (default off)
//
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const UAS = {
    mobile: 'Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0',
    desktop: 'Mozilla/5.0 (X11; Linux aarch64; rv:140.0) Gecko/20100101 Firefox/140.0',
};
// Single sign-on providers that must stay inside the app during login.
const SSO = ['accounts.google.com', 'appleid.apple.com', 'login.microsoftonline.com', 'login.live.com'];
const DEFAULT_PERMISSIONS = ['Internet', 'WebView', 'Audio', 'Pictures', 'Videos', 'Downloads'];
const ICON_SIZES = [86, 108, 128, 172];
// Gecko prefs set at startup. Sailfish ships apz.content_response_timeout = 600 ms and
// touch-action support off, so on script-heavy sites a scroll can freeze for up to 0.6 s
// at touch-down while async scrolling waits for the page's busy main thread. Measured on
// Instagram: early-fling frame rate went from ~50% to ~86% of vsyncs with these values.
// Sailfish also pre-paints only 1.5x (scrolling) / 1.8x (still) the screen height, so fast
// flings outran painting and showed black areas; 3x removed nearly all of them on Instagram.
const DEFAULT_PREFS = {
    'apz.content_response_timeout': 100,
    'layout.css.touch_action.enabled': true,
    'apz.y_skate_size_multiplier': '3.0',
    'apz.y_stationary_size_multiplier': '3.0',
};
// Dark mode by default. content-override (0=dark, 1=light) decides what the site's prefers-color-scheme
// media queries match; ui.systemUsesDarkTheme is the same request for Gecko's own chrome and
// for sites that read it. Sites without a dark theme stay light either way.
const THEME_PREFS = {
    dark: { 'layout.css.prefers-color-scheme.content-override': 0, 'ui.systemUsesDarkTheme': 1 },
    light: { 'layout.css.prefers-color-scheme.content-override': 1, 'ui.systemUsesDarkTheme': 0 },
    system: {},
};

function die(msg) { console.error('make-wrapper: ' + msg); process.exit(1); }

const argv = process.argv.slice(2);
let cfgPath = null, outArg = null, buildRpm = false;
for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--rpm') buildRpm = true;
    else if (argv[i] === '--out') {
        outArg = argv[++i];
        if (!outArg) die('--out needs a directory');
    }
    else if (argv[i] === '-h' || argv[i] === '--help') { console.log('usage: make-wrapper.js <config.json> [--out DIR] [--rpm]'); process.exit(0); }
    else if (!cfgPath) cfgPath = argv[i];
    else die('unexpected argument: ' + argv[i]);
}
if (!cfgPath) die('usage: make-wrapper.js <config.json> [--out DIR] [--rpm]');

let cfg;
try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch (e) { die(cfgPath + ': ' + e.message); }
for (const k of ['id', 'title', 'url', 'domains', 'color']) if (cfg[k] === undefined) die('config is missing "' + k + '"');
if (!/^[a-z0-9]+$/.test(cfg.id)) die('"id" must be lowercase letters and digits only');
if (!/^#[0-9a-fA-F]{6}$/.test(cfg.color)) die('"color" must look like "#rrggbb"');
if (!Array.isArray(cfg.domains) || !cfg.domains.length) die('"domains" must be a non-empty array');
if (!/^https?:\/\//.test(cfg.url)) die('"url" must start with http:// or https://');

const app = 'harbour-' + cfg.id;
const out = path.resolve(outArg || path.join('build', cfg.id));
const ua = UAS[cfg.ua || 'mobile'] || cfg.ua;
// isInternal() lowercases the host, so the domains must be lowercase too.
const domains = cfg.domains.map(d => String(d).toLowerCase()).concat(SSO);
const version = cfg.version || '1.0.0';
const summary = cfg.summary || cfg.title + ' as a Sailfish OS app (unofficial web wrapper)';
const permissions = cfg.permissions || DEFAULT_PERMISSIONS;
const oneLine = v => String(v).replace(/[\r\n]+/g, ' ');
// RPM expands %name macros everywhere in a spec, so free text must write % as %%.
const specText = v => oneLine(v).replace(/%/g, '%%');
const theme = cfg.theme === undefined ? 'dark' : cfg.theme;
if (!Object.prototype.hasOwnProperty.call(THEME_PREFS, theme))
    die('"theme" must be "dark", "light" or "system"');
if (cfg.prefs !== undefined && (typeof cfg.prefs !== 'object' || Array.isArray(cfg.prefs) || cfg.prefs === null))
    die('"prefs" must be an object of { "pref.name": value }');
// Theme prefs sit between the scrolling defaults and the user's prefs, so a user's "prefs"
// still overrides them and can still remove one with null.
const prefs = Object.assign({}, DEFAULT_PREFS, THEME_PREFS[theme], cfg.prefs || {});
for (const [k, v] of Object.entries(prefs)) {
    if (v === null) delete prefs[k];
    else if (!['string', 'number', 'boolean'].includes(typeof v)) die('pref "' + k + '" must be a string, number or boolean');
    else if (typeof v === 'number' && !Number.isInteger(v)) die('pref "' + k + '": Gecko float prefs are strings, write "' + v + '"');
}
const zoom = cfg.zoom === undefined ? 1 : cfg.zoom;
if (typeof zoom !== 'number' || !(zoom >= 0.5 && zoom <= 3)) die('"zoom" must be a number between 0.5 and 3');
const keepalive = cfg.keepalive === undefined ? 0 : cfg.keepalive;
if (typeof keepalive !== 'number' || !(keepalive === 0 || (keepalive >= 1 && keepalive <= 720)))
    die('"keepalive" must be a number of minutes between 1 and 720');
const prefType = v => 'WebEngineSettings.' + (typeof v === 'boolean' ? 'BoolPref' : typeof v === 'number' ? 'IntPref' : 'StringPref');

function write(p, s) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); }

fs.rmSync(path.join(out, 'qml'), { recursive: true, force: true });
write(path.join(out, 'qml', app + '.qml'), `import QtQuick 2.0
import Sailfish.Silica 1.0
import "pages"

ApplicationWindow {
    id: appWindow
    property string homeUrl: ${JSON.stringify(cfg.url)}
    property string pageTitle: ${JSON.stringify(cfg.title)}
    property Item webPage
    initialPage: Component { WebPage { Component.onCompleted: appWindow.webPage = this } }
    cover: Qt.resolvedUrl("cover/CoverPage.qml")
    allowedOrientations: defaultAllowedOrientations
    _defaultPageOrientations: Orientation.All
}
`);

write(path.join(out, 'qml/pages/WebPage.qml'), `import QtQuick 2.0
import Sailfish.Silica 1.0
import Sailfish.WebView 1.0
import Sailfish.WebEngine 1.0

WebViewPage {
    id: page
    allowedOrientations: Orientation.All

    // Edit these to change behaviour.
    readonly property string userAgent: ${JSON.stringify(ua)}
    readonly property var internalDomains: ${JSON.stringify(domains)}

    function isInternal(u) {
        var m = String(u).match(/^[a-z]+:\\/\\/([^\\/:?#]+)/i)
        if (!m) return true            // about:, data:, blob: etc.
        var host = m[1].toLowerCase()
        for (var i = 0; i < internalDomains.length; i++) {
            var d = internalDomains[i]
            if (host === d || host.slice(-(d.length + 1)) === "." + d) return true
        }
        return false
    }
    // The engine's default pixel ratio, same rule as sailfish-components-webview
    // (lib/webenginesettings.cpp). WebEngineSettings.pixelRatio can't be read for this:
    // it is saved in the profile (layout.css.devPixelsPerPx) and is not loaded yet here.
    function defaultPixelRatio() {
        var whole = function(r) { return (Screen.width / r) % 1 === 0 && (Screen.height / r) % 1 === 0 }
        var r = Math.round(1.5 * Theme.pixelRatio / 0.5) * 0.5
        if (r >= 2.0 && !whole(r)) { if (whole(Math.floor(r))) r = Math.floor(r) }
        else if (Screen.width >= 1080) r = Math.round(r)
        return r
    }
    // Plain links and redirects in the same window: a page outside internalDomains opens in the
    // browser, and the app goes back to where it was (onOpenUrlInNewWindow only sees
    // target=_blank and window.open).
    // Loop guard: the same outside URL again within 5 s means the page we went back to sends
    // us out again (meta refresh or JS redirect page), or the start page redirects outside.
    // Then don't open the browser again: step back past that page, or stop at the start page.
    property string lastExternal: ""
    property real lastExternalAt: 0
    property int externalRepeats: 0
    property bool skipBack: false
    function routeUrl(u) {
        if (isInternal(u)) {
            if (page.skipBack) {
                page.skipBack = false
                if (webView.canGoBack) webView.goBack()
            }
            return
        }
        webView.stop()
        var s = String(u), now = Date.now()
        var again = s === page.lastExternal && now - page.lastExternalAt < 5000
        page.lastExternal = s
        page.lastExternalAt = now
        page.externalRepeats = again ? page.externalRepeats + 1 : 0
        if (!again) {
            console.log("[wrapper] external, opening in the browser:", s)
            Qt.openUrlExternally(u)
            if (webView.canGoBack) webView.goBack()
            else webView.load(appWindow.homeUrl)
        } else if (webView.canGoBack && page.externalRepeats <= 2) {
            console.log("[wrapper] redirected out again, going back past it:", s)
            page.skipBack = true
            webView.goBack()
        } else {
            console.log("[wrapper] redirect loop to", s, "- if it is the start page, add its domain to domains")
        }
    }
    function goHome() { webView.load(appWindow.homeUrl) }
    function reload() { webView.reload() }
${keepalive ? `
    // Keep-alive: the site logs you out after a while without activity. While the app is in
    // the background, reload the page every ${keepalive} min so its session requests restart that timer.
    Timer {
        interval: ${keepalive} * 60 * 1000
        repeat: true
        running: Qt.application.state !== Qt.ApplicationActive
        onTriggered: { console.log("[wrapper] keep-alive reload"); webView.reload() }
    }
` : ''}
    WebView {
        id: webView
        anchors.fill: parent
        httpUserAgent: page.userAgent
        url: appWindow.homeUrl

        onUrlChanged: {
            console.log("[wrapper] url:", url)
            page.routeUrl(url)
        }
        onLoadingChanged: console.log("[wrapper] loading:", loading, url)
        onTitleChanged: if (title) appWindow.pageTitle = title
        // target=_blank / window.open: keep site + login pages inside, send the rest to the browser
        // Inject polyfills (common/polyfills.js) into every page before its own scripts run
        onViewInitialized: webView.loadFrameScript(Qt.resolvedUrl("../framescript.js"))
        onOpenUrlInNewWindow: {
            console.log("[wrapper] new window:", url)
            if (page.isInternal(url)) webView.load(url)
            else Qt.openUrlExternally(url)
        }
    }

    Component.onCompleted: {
        WebEngineSettings.setPreference("general.useragent.override", userAgent)
${Object.entries(prefs).map(([k, v]) => `        WebEngineSettings.setPreference(${JSON.stringify(k)}, ${JSON.stringify(v)}, ${prefType(v)})`).join('\n')}
        // Page zoom. Set every start (also at zoom 1) so a value saved in the profile is replaced.
        WebEngineSettings.pixelRatio = defaultPixelRatio() * ${zoom}
    }
}
`);

const polyfills = fs.readFileSync(path.join(__dirname, 'common/polyfills.js'), 'utf8');
write(path.join(out, 'qml/framescript.js'), `// Frame script (content process). Generated by make-wrapper.js.
const POLYFILLS = ${JSON.stringify(polyfills)};
addEventListener("DOMWindowCreated", function (e) {
    try {
        const win = e.target.defaultView;
        if (!win || !/^https?:/.test(win.location.href)) return;
        const sb = Components.utils.Sandbox(win, { sandboxPrototype: win, wantXrays: false, sameZoneAs: win });
        Components.utils.evalInSandbox(POLYFILLS, sb);
    } catch (err) {
        dump("[wrapper] polyfill injection failed: " + err + "\\n");
    }
}, false);
`);

write(path.join(out, 'qml/cover/CoverPage.qml'), `import QtQuick 2.0
import Sailfish.Silica 1.0

CoverBackground {
    Image {
        anchors.centerIn: parent
        anchors.verticalCenterOffset: -Theme.paddingLarge * 2
        source: "/usr/share/${app}/icons/128x128/${app}.png"
        width: Theme.iconSizeLarge; height: width
    }
    Label {
        anchors { horizontalCenter: parent.horizontalCenter; bottom: parent.bottom; bottomMargin: Theme.itemSizeLarge }
        width: parent.width - 2 * Theme.paddingMedium
        horizontalAlignment: Text.AlignHCenter
        text: ${JSON.stringify(cfg.title)}
        font.pixelSize: Theme.fontSizeMedium
        truncationMode: TruncationMode.Fade
    }
    CoverActionList {
        CoverAction {
            iconSource: "image://theme/icon-cover-refresh"
            onTriggered: if (appWindow.webPage) appWindow.webPage.reload()
        }
        CoverAction {
            iconSource: "image://theme/icon-cover-next"
            onTriggered: if (appWindow.webPage) appWindow.webPage.goHome()
        }
    }
}
`);

// ---- icon: brand-coloured circle with a white ring, drawn into a PNG ----
function crc32(buf) {
    let c, crc = 0xffffffff;
    for (let n = 0; n < buf.length; n++) {
        c = (crc ^ buf[n]) & 0xff;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crc = (crc >>> 8) ^ c;
    }
    return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
}
function icon(size, hex) {
    const [R, G, B] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
    const raw = Buffer.alloc(size * (size * 4 + 1));
    const c = size / 2, r = size / 2 - 1, ring1 = r * 0.42, ring2 = r * 0.58;
    for (let y = 0; y < size; y++) {
        raw[y * (size * 4 + 1)] = 0;
        for (let x = 0; x < size; x++) {
            const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
            const a = Math.max(0, Math.min(1, r - d + 0.5));           // anti-aliased disc
            const w = Math.max(0, Math.min(1, Math.min(d - ring1, ring2 - d) + 0.5)); // white ring
            const o = y * (size * 4 + 1) + 1 + x * 4;
            raw[o] = Math.round(R + (255 - R) * w); raw[o + 1] = Math.round(G + (255 - G) * w);
            raw[o + 2] = Math.round(B + (255 - B) * w); raw[o + 3] = Math.round(a * 255);
        }
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
for (const s of ICON_SIZES) {
    const png = icon(s, cfg.color);
    write(path.join(out, `icons/${s}x${s}/${app}.png`), png);
}


const sailjail = cfg.sandbox === false ? 'Sandboxing=Disabled\n' :
`OrganizationName=${app}
ApplicationName=${app}
Permissions=${permissions.join(';')}
`;
write(path.join(out, app + '.desktop'), `[Desktop Entry]
Type=Application
Name=${oneLine(cfg.title)}
Icon=${app}
Exec=sailfish-qml ${app}

[X-Sailjail]
${sailjail}`);

write(path.join(out, 'rpm', app + '.spec'), `# Generated by make-wrapper.js
Name:       ${app}
Version:    ${version}
Release:    1
Summary:    ${specText(summary)}
License:    PolyForm-Noncommercial-1.0.0
BuildArch:  noarch
Requires:   libsailfishapp-launcher
Requires:   sailfishsilica-qt5
Requires:   sailfish-components-webview-qt5

# QML, PNG and a desktop file only: nothing to strip or byte-compile
%global __os_install_post %{nil}
%global debug_package %{nil}

%description
${specText(summary)}. Opens ${specText(cfg.url)} in the Sailfish WebView.

%install
mkdir -p %{buildroot}%{_datadir}/%{name}
cp -r %{_sourcedir}/qml %{_sourcedir}/icons %{buildroot}%{_datadir}/%{name}/
install -D -m 644 %{_sourcedir}/%{name}.desktop %{buildroot}%{_datadir}/applications/%{name}.desktop
for s in ${ICON_SIZES.join(' ')}; do
    install -D -m 644 %{_sourcedir}/icons/${'$'}{s}x${'$'}{s}/%{name}.png \\
        %{buildroot}%{_datadir}/icons/hicolor/${'$'}{s}x${'$'}{s}/apps/%{name}.png
done

%files
%{_datadir}/%{name}
%{_datadir}/applications/%{name}.desktop
${ICON_SIZES.map(s => `%{_datadir}/icons/hicolor/${s}x${s}/apps/%{name}.png`).join('\n')}
`);

console.log('generated', app, '->', out);

if (buildRpm) {
    const top = path.join(out, 'rpmbuild');
    execFileSync('rpmbuild', ['-bb', '--define', '_topdir ' + top, '--define', '_sourcedir ' + out,
        path.join(out, 'rpm', app + '.spec')], { stdio: 'inherit' });
    const dir = path.join(top, 'RPMS', 'noarch');
    for (const f of fs.readdirSync(dir)) if (f.startsWith(app + '-')) console.log('built', path.join(dir, f));
}
