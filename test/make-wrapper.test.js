// Tests for make-wrapper.js: runs the generator on temporary configs and checks the files
// it writes. Needs only Node.js; the RPM test is skipped when rpmbuild is not installed.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'make-wrapper.js');
const EXAMPLES = fs.readdirSync(path.join(ROOT, 'examples')).filter(f => f.endsWith('.json')).sort();
const MINIMAL = {
    id: 'mysite',
    title: 'My Site',
    url: 'https://example.com/',
    domains: ['example.com', 'examplecdn.net'],
    color: '#3366cc',
};
const ICON_SIZES = [86, 108, 128, 172];

function tmpDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'make-wrapper-test-'));
    test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

// Runs make-wrapper.js with `args`; a `cfg` object is written to a temporary file first.
function makeWrapper(cfg, args = []) {
    const dir = tmpDir();
    const out = path.join(dir, 'out');
    let cfgPath = cfg;
    if (typeof cfg === 'object') {
        cfgPath = path.join(dir, 'config.json');
        fs.writeFileSync(cfgPath, JSON.stringify(cfg));
    }
    const argv = [SCRIPT].concat(cfgPath === undefined ? [] : [cfgPath], args.length ? args : ['--out', out]);
    const r = spawnSync(process.execPath, argv, { cwd: dir, encoding: 'utf8' });
    return {
        status: r.status, stdout: r.stdout, stderr: r.stderr, out,
        read: rel => fs.readFileSync(path.join(out, rel), 'utf8'),
    };
}

function generate(cfg) {
    const r = makeWrapper(cfg);
    assert.equal(r.status, 0, r.stderr);
    return r;
}

function withConfig(changes) {
    const cfg = Object.assign({}, MINIMAL, changes);
    for (const k of Object.keys(changes)) if (changes[k] === undefined) delete cfg[k];
    return cfg;
}

function assertRejected(cfg, message) {
    const r = makeWrapper(cfg);
    assert.equal(r.status, 1);
    assert.match(r.stderr, message);
}

function listFiles(dir, base = dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory()
        ? listFiles(path.join(dir, e.name), base)
        : [path.relative(base, path.join(dir, e.name)).split(path.sep).join('/')]).sort();
}

// The isInternal() function of a generated WebPage.qml, runnable in Node.
function loadIsInternal(webPageQml) {
    const domains = JSON.parse(webPageQml.match(/readonly property var internalDomains: (.*)\n/)[1]);
    const body = webPageQml.match(/ {4}function isInternal\(u\) \{\n[\s\S]*?\n {4}\}\n/)[0];
    return new Function('internalDomains', body + 'return isInternal;')(domains);
}

function prefLines(webPageQml) {
    return webPageQml.split('\n').filter(l => l.includes('WebEngineSettings.setPreference(')).map(l => l.trim());
}

// ---- examples ----

for (const name of EXAMPLES) {
    test(`examples/${name} generates every source file`, () => {
        const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', name), 'utf8'));
        const app = 'harbour-' + cfg.id;
        const r = generate(path.join(ROOT, 'examples', name));
        assert.match(r.stdout, new RegExp('generated ' + app));
        assert.deepEqual(listFiles(r.out), [
            `${app}.desktop`,
            ...ICON_SIZES.map(s => `icons/${s}x${s}/${app}.png`).sort(),
            'qml/cover/CoverPage.qml',
            'qml/framescript.js',
            `qml/${app}.qml`,
            'qml/pages/WebPage.qml',
            `rpm/${app}.spec`,
        ].sort());
        assert.match(r.read(`qml/${app}.qml`), new RegExp('property string homeUrl: ' + JSON.stringify(cfg.url)));
        assert.match(r.read(`rpm/${app}.spec`), new RegExp('^Version: +' + cfg.version.replace(/\./g, '\\.') + '$', 'm'));
        assert.match(r.read(`${app}.desktop`), new RegExp('^Name=' + cfg.title.replace(/[()]/g, '\\$&') + '$', 'm'));
        const isInternal = loadIsInternal(r.read('qml/pages/WebPage.qml'));
        for (const d of cfg.domains) assert.equal(isInternal('https://' + d + '/'), true, d);
    });
}

test('README package file names match the example versions', () => {
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    const names = readme.match(/harbour-[a-z0-9]+-\d[\w.]*-1\.noarch\.rpm/g) || [];
    assert.ok(names.length > 0);
    for (const name of names) {
        const [, id, version] = name.match(/^harbour-([a-z0-9]+)-(.+)-1\.noarch\.rpm$/);
        const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', id + '.json'), 'utf8'));
        assert.equal(version, cfg.version || '1.0.0', name);
    }
});

test('generated QML and frame script stay ES5-safe for Qt 5.6', () => {
    for (const name of EXAMPLES) {
        const r = generate(path.join(ROOT, 'examples', name));
        for (const f of listFiles(path.join(r.out, 'qml')).filter(f => f.endsWith('.qml'))) {
            const src = r.read('qml/' + f);
            assert.doesNotMatch(src, /=>|`|^\s*(let|const|class) /m, f);
        }
    }
});

// ---- defaults ----

test('defaults: mobile UA, version 1.0.0, summary, Sailjail permissions, zoom 1', () => {
    const r = generate(MINIMAL);
    const page = r.read('qml/pages/WebPage.qml');
    assert.match(page, /userAgent: "Mozilla\/5\.0 \(Android 15; Mobile; rv:140\.0\) Gecko\/140\.0 Firefox\/140\.0"/);
    assert.match(page, /WebEngineSettings\.pixelRatio = defaultPixelRatio\(\) \* 1\n/);
    const spec = r.read('rpm/harbour-mysite.spec');
    assert.match(spec, /^Name: +harbour-mysite$/m);
    assert.match(spec, /^Version: +1\.0\.0$/m);
    assert.match(spec, /^Summary: +My Site as a Sailfish OS app \(unofficial web wrapper\)$/m);
    assert.match(spec, /^My Site as a Sailfish OS app \(unofficial web wrapper\)\. Opens https:\/\/example\.com\/ in/m);
    assert.equal(r.read('harbour-mysite.desktop'), `[Desktop Entry]
Type=Application
Name=My Site
Icon=harbour-mysite
Exec=sailfish-qml harbour-mysite

[X-Sailjail]
OrganizationName=harbour-mysite
ApplicationName=harbour-mysite
Permissions=Internet;WebView;Audio;Pictures;Videos;Downloads
`);
});

test('default Gecko prefs are set with their types', () => {
    const page = generate(MINIMAL).read('qml/pages/WebPage.qml');
    assert.deepEqual(prefLines(page), [
        'WebEngineSettings.setPreference("general.useragent.override", userAgent)',
        'WebEngineSettings.setPreference("apz.content_response_timeout", 100, WebEngineSettings.IntPref)',
        'WebEngineSettings.setPreference("layout.css.touch_action.enabled", true, WebEngineSettings.BoolPref)',
        'WebEngineSettings.setPreference("apz.y_skate_size_multiplier", "3.0", WebEngineSettings.StringPref)',
        'WebEngineSettings.setPreference("apz.y_stationary_size_multiplier", "3.0", WebEngineSettings.StringPref)',
        'WebEngineSettings.setPreference("layout.css.prefers-color-scheme.content-override", 0, WebEngineSettings.IntPref)',
        'WebEngineSettings.setPreference("ui.systemUsesDarkTheme", 1, WebEngineSettings.IntPref)',
    ]);
});

test('spec installs the QML, desktop file and every icon size', () => {
    const spec = generate(MINIMAL).read('rpm/harbour-mysite.spec');
    assert.match(spec, /^BuildArch: +noarch$/m);
    assert.match(spec, /^License: +PolyForm-Noncommercial-1\.0\.0$/m);
    assert.match(spec, /^for s in 86 108 128 172; do$/m);
    for (const s of ICON_SIZES)
        assert.match(spec, new RegExp(`^%\\{_datadir\\}/icons/hicolor/${s}x${s}/apps/%\\{name\\}\\.png$`, 'm'));
    assert.match(spec, /^%\{_datadir\}\/applications\/%\{name\}\.desktop$/m);
});

test('cover shows the title and the 128px icon', () => {
    const cover = generate(MINIMAL).read('qml/cover/CoverPage.qml');
    assert.match(cover, /source: "\/usr\/share\/harbour-mysite\/icons\/128x128\/harbour-mysite\.png"/);
    assert.match(cover, /text: "My Site"/);
});

test('frame script embeds common/polyfills.js', () => {
    const script = generate(MINIMAL).read('qml/framescript.js');
    const polyfills = fs.readFileSync(path.join(ROOT, 'common/polyfills.js'), 'utf8');
    assert.ok(script.includes('const POLYFILLS = ' + JSON.stringify(polyfills) + ';'));
});

// ---- optional keys ----

test('theme: dark is the default and sets both dark prefs', () => {
    const page = generate(MINIMAL).read('qml/pages/WebPage.qml');
    assert.ok(page.includes('setPreference("layout.css.prefers-color-scheme.content-override", 0, WebEngineSettings.IntPref)'));
    assert.ok(page.includes('setPreference("ui.systemUsesDarkTheme", 1, WebEngineSettings.IntPref)'));
});

test('theme "light" sets the light values', () => {
    const page = generate(withConfig({ theme: 'light' })).read('qml/pages/WebPage.qml');
    assert.ok(page.includes('setPreference("layout.css.prefers-color-scheme.content-override", 1, WebEngineSettings.IntPref)'));
    assert.ok(page.includes('setPreference("ui.systemUsesDarkTheme", 0, WebEngineSettings.IntPref)'));
    assert.ok(!page.includes('content-override", 0'));
});

test('theme "system" sets neither theme pref', () => {
    const page = generate(withConfig({ theme: 'system' })).read('qml/pages/WebPage.qml');
    assert.ok(!page.includes('prefers-color-scheme'));
    assert.ok(!page.includes('ui.systemUsesDarkTheme'));
});

test('prefs override the theme prefs', () => {
    const page = generate(withConfig({ theme: 'light', prefs: {
        'layout.css.prefers-color-scheme.content-override': 0,
        'ui.systemUsesDarkTheme': null,
    } })).read('qml/pages/WebPage.qml');
    assert.ok(page.includes('setPreference("layout.css.prefers-color-scheme.content-override", 0, WebEngineSettings.IntPref)'));
    assert.ok(!page.includes('ui.systemUsesDarkTheme'));
});

test('ua "desktop" and a custom user-agent string', () => {
    assert.match(generate(withConfig({ ua: 'desktop' })).read('qml/pages/WebPage.qml'),
        /userAgent: "Mozilla\/5\.0 \(X11; Linux aarch64; rv:140\.0\) Gecko\/20100101 Firefox\/140\.0"/);
    assert.match(generate(withConfig({ ua: 'MyAgent/1.0' })).read('qml/pages/WebPage.qml'),
        /userAgent: "MyAgent\/1\.0"/);
});

test('version, summary and permissions are used', () => {
    const r = generate(withConfig({ version: '2.3.4', summary: 'Just a site', permissions: ['Internet', 'Camera'] }));
    const spec = r.read('rpm/harbour-mysite.spec');
    assert.match(spec, /^Version: +2\.3\.4$/m);
    assert.match(spec, /^Summary: +Just a site$/m);
    assert.match(r.read('harbour-mysite.desktop'), /^Permissions=Internet;Camera$/m);
});

test('% in the summary and url is escaped from RPM macro expansion', () => {
    const spec = generate(withConfig({ summary: '100% %{name}', url: 'https://example.com/a%20b' }))
        .read('rpm/harbour-mysite.spec');
    assert.match(spec, /^Summary: +100%% %%\{name\}$/m);
    assert.match(spec, /^100%% %%\{name\}\. Opens https:\/\/example\.com\/a%%20b in/m);
});

test('sandbox false disables Sailjail', () => {
    const desktop = generate(withConfig({ sandbox: false })).read('harbour-mysite.desktop');
    assert.match(desktop, /\[X-Sailjail\]\nSandboxing=Disabled\n$/);
    assert.doesNotMatch(desktop, /Permissions=/);
});

test('title and summary are kept on one line in the desktop file and spec', () => {
    const r = generate(withConfig({ title: 'Two\nLines', summary: 'A\r\nB' }));
    assert.match(r.read('harbour-mysite.desktop'), /^Name=Two Lines$/m);
    assert.match(r.read('rpm/harbour-mysite.spec'), /^Summary: +A B$/m);
    assert.match(r.read('qml/harbour-mysite.qml'), /property string pageTitle: "Two\\nLines"/);
});

test('prefs are merged over the defaults; null removes a default', () => {
    const page = generate(withConfig({ prefs: {
        'apz.content_response_timeout': 250,
        'layout.css.touch_action.enabled': null,
        'media.autoplay.default': 5,
        'some.string': 'x',
        'some.bool': false,
    } })).read('qml/pages/WebPage.qml');
    const lines = prefLines(page);
    assert.ok(lines.includes('WebEngineSettings.setPreference("apz.content_response_timeout", 250, WebEngineSettings.IntPref)'));
    assert.ok(lines.includes('WebEngineSettings.setPreference("media.autoplay.default", 5, WebEngineSettings.IntPref)'));
    assert.ok(lines.includes('WebEngineSettings.setPreference("some.string", "x", WebEngineSettings.StringPref)'));
    assert.ok(lines.includes('WebEngineSettings.setPreference("some.bool", false, WebEngineSettings.BoolPref)'));
    assert.ok(!page.includes('layout.css.touch_action.enabled'));
});

test('zoom scales the default pixel ratio', () => {
    assert.match(generate(withConfig({ zoom: 1.25 })).read('qml/pages/WebPage.qml'),
        /WebEngineSettings\.pixelRatio = defaultPixelRatio\(\) \* 1\.25\n/);
});

test('keepalive adds a background-only reload timer, and is absent by default', () => {
    const page = generate(withConfig({ keepalive: 15 })).read('qml/pages/WebPage.qml');
    assert.match(page, /interval: 15 \* 60 \* 1000/);
    assert.match(page, /running: Qt\.application\.state !== Qt\.ApplicationActive/);
    assert.ok(!generate(withConfig({})).read('qml/pages/WebPage.qml').includes('keep-alive'));
});

// ---- link routing ----

// Runs WebPage.qml's routeUrl() against a fake web view with a history list. redirects maps a
// URL to [target, kind]: 'replace' (HTTP 302, no history entry) or 'push' (meta refresh / JS
// redirect page, which stays in history and redirects again when you go back to it).
function simulate(redirects, steps) {
    const qml = generate(MINIMAL).read('qml/pages/WebPage.qml');
    const isInternal = loadIsInternal(qml);
    const body = qml.match(/ {4}function routeUrl\(u\) \{\n[\s\S]*?\n {4}\}\n/)[0];
    let now = 0;
    const opened = [], queue = [], history = [];
    let idx = -1, events = 0;
    const page = { lastExternal: '', lastExternalAt: 0, externalRepeats: 0, skipBack: false };
    const show = () => {
        const u = history[idx];
        assert.ok(++events < 100, 'navigation loop');
        routeUrl(u);
        const r = redirects[u];
        if (r && r[1] === 'push') queue.push(() => { if (history[idx] === u) go(r[0]); });
    };
    const go = (u) => {
        while (redirects[u] && redirects[u][1] === 'replace') u = redirects[u][0];
        history.splice(idx + 1, history.length, u);
        idx = history.length - 1;
        show();
    };
    const webView = {
        get canGoBack() { return idx > 0; },
        goBack() { idx--; queue.push(show); },
        load(u) { queue.push(() => go(u)); },
        stop() {},
    };
    const routeUrl = new Function('isInternal', 'page', 'webView', 'Qt', 'appWindow', 'Date', 'console',
        body + 'return routeUrl;')(isInternal, page, webView, { openUrlExternally: u => opened.push(u) },
        { homeUrl: MINIMAL.url }, { now: () => now }, { log() {} });
    for (const step of steps) {
        if (typeof step === 'number') now += step;
        else go(step);
        while (queue.length) queue.shift()();
    }
    return { opened, url: history[idx] };
}

test('same-window navigation to an outside site opens it in the browser and goes back', () => {
    const r = simulate({}, ['https://example.com/', 'https://drive.google.com/doc']);
    assert.deepEqual(r.opened, ['https://drive.google.com/doc']);
    assert.equal(r.url, 'https://example.com/');
});

test('an HTTP redirect to an outside site opens the browser once and goes back', () => {
    const r = simulate({ 'https://example.com/go': ['https://other.org/', 'replace'] },
        ['https://example.com/', 'https://example.com/go']);
    assert.deepEqual(r.opened, ['https://other.org/']);
    assert.equal(r.url, 'https://example.com/');
});

test('a redirect page in history does not open the browser over and over', () => {
    const r = simulate({ 'https://l.example.com/x': ['https://other.org/', 'push'] },
        ['https://example.com/', 'https://l.example.com/x']);
    assert.deepEqual(r.opened, ['https://other.org/']);
    assert.equal(r.url, 'https://example.com/');
});

test('a start page that redirects outside opens the browser once and stops', () => {
    const r = simulate({ 'https://example.com/': ['https://other.org/', 'replace'] }, ['https://example.com/']);
    assert.deepEqual(r.opened, ['https://other.org/']);
});

test('the same outside link opens again after the loop guard window', () => {
    const r = simulate({}, ['https://example.com/', 'https://other.org/', 6000, 'https://other.org/']);
    assert.deepEqual(r.opened, ['https://other.org/', 'https://other.org/']);
});

test('isInternal keeps listed domains, subdomains and SSO pages inside the app', () => {
    const isInternal = loadIsInternal(generate(MINIMAL).read('qml/pages/WebPage.qml'));
    assert.equal(isInternal('https://example.com/a'), true);
    assert.equal(isInternal('https://www.example.com/'), true);
    assert.equal(isInternal('HTTPS://WWW.EXAMPLE.COM/'), true);
    assert.equal(isInternal('https://img.examplecdn.net:8443/x.png'), true);
    assert.equal(isInternal('https://accounts.google.com/signin'), true);
    assert.equal(isInternal('https://login.microsoftonline.com/'), true);
    assert.equal(isInternal('about:blank'), true);
    assert.equal(isInternal('data:text/html,hi'), true);
    assert.equal(isInternal('https://notexample.com/'), false);
    assert.equal(isInternal('https://example.com.evil.net/'), false);
    assert.equal(isInternal('https://example.com@evil.net/'), false);
    assert.equal(isInternal('https://google.com/'), false);
});

test('domains match case-insensitively', () => {
    const isInternal = loadIsInternal(generate(withConfig({ domains: ['Example.COM'] })).read('qml/pages/WebPage.qml'));
    assert.equal(isInternal('https://www.example.com/'), true);
    assert.equal(isInternal('https://EXAMPLE.com/'), true);
});

// ---- icon ----

function parsePng(buf) {
    assert.deepEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const chunks = {};
    for (let o = 8; o < buf.length;) {
        const len = buf.readUInt32BE(o), type = buf.toString('latin1', o + 4, o + 8);
        assert.equal(buf.readUInt32BE(o + 8 + len), zlib.crc32(buf.subarray(o + 4, o + 8 + len)), type + ' CRC');
        chunks[type] = buf.subarray(o + 8, o + 8 + len);
        o += 12 + len;
    }
    const size = chunks.IHDR.readUInt32BE(0);
    assert.equal(chunks.IHDR.readUInt32BE(4), size);
    assert.deepEqual([chunks.IHDR[8], chunks.IHDR[9]], [8, 6]); // 8-bit RGBA
    assert.ok('IEND' in chunks);
    const raw = zlib.inflateSync(chunks.IDAT);
    assert.equal(raw.length, size * (size * 4 + 1));
    const pixel = (x, y) => [...raw.subarray(y * (size * 4 + 1) + 1 + x * 4, y * (size * 4 + 1) + 5 + x * 4)];
    return { size, pixel };
}

test('icons are valid RGBA PNGs in the configured colour', () => {
    const r = generate(MINIMAL);
    for (const s of ICON_SIZES) {
        const png = parsePng(fs.readFileSync(path.join(r.out, `icons/${s}x${s}/harbour-mysite.png`)));
        assert.equal(png.size, s);
        assert.equal(png.pixel(0, 0)[3], 0, 'corner is transparent');
        assert.deepEqual(png.pixel(s / 2, s / 2), [0x33, 0x66, 0xcc, 255], 'centre has the colour');
        assert.deepEqual(png.pixel(Math.round(s * 0.75), s / 2), [255, 255, 255, 255], 'white ring');
    }
});

// ---- validation and command line ----

test('missing required keys are rejected', () => {
    for (const k of ['id', 'title', 'url', 'domains', 'color'])
        assertRejected(withConfig({ [k]: undefined }), new RegExp('config is missing "' + k + '"'));
});

test('invalid values are rejected', () => {
    assertRejected(withConfig({ id: 'My-Site' }), /"id" must be lowercase letters and digits only/);
    assertRejected(withConfig({ color: '#36c' }), /"color" must look like "#rrggbb"/);
    assertRejected(withConfig({ domains: [] }), /"domains" must be a non-empty array/);
    assertRejected(withConfig({ domains: 'example.com' }), /"domains" must be a non-empty array/);
    assertRejected(withConfig({ url: 'example.com' }), /"url" must start with http:\/\/ or https:\/\//);
    assertRejected(withConfig({ prefs: [] }), /"prefs" must be an object/);
    assertRejected(withConfig({ prefs: null }), /"prefs" must be an object/);
    assertRejected(withConfig({ prefs: { a: {} } }), /pref "a" must be a string, number or boolean/);
    assertRejected(withConfig({ prefs: { a: 1.5 } }), /pref "a": Gecko float prefs are strings, write "1\.5"/);
    assertRejected(withConfig({ theme: 'sepia' }), /"theme" must be "dark", "light" or "system"/);
    assertRejected(withConfig({ theme: 1 }), /"theme" must be "dark", "light" or "system"/);
    assertRejected(withConfig({ zoom: 0.4 }), /"zoom" must be a number between 0\.5 and 3/);
    assertRejected(withConfig({ zoom: 3.5 }), /"zoom" must be a number between 0\.5 and 3/);
    assertRejected(withConfig({ keepalive: 0.5 }), /"keepalive" must be a number of minutes/);
    assertRejected(withConfig({ keepalive: '15' }), /"keepalive" must be a number of minutes/);
    assertRejected(withConfig({ zoom: '1.25' }), /"zoom" must be a number between 0\.5 and 3/);
});

test('unreadable or invalid JSON config is rejected', () => {
    const dir = tmpDir();
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, '{ "id": ');
    let r = makeWrapper(bad);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^make-wrapper: .*bad\.json: /);
    r = makeWrapper(path.join(dir, 'missing.json'));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /missing\.json: ENOENT/);
});

test('command line: usage, --help and extra arguments', () => {
    let r = makeWrapper(undefined, ['--rpm']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /usage: make-wrapper\.js <config\.json> \[--out DIR\] \[--rpm\]/);
    r = makeWrapper(undefined, ['--help']);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^usage: make-wrapper\.js/);
    r = makeWrapper(MINIMAL, ['a.json', 'b.json']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /unexpected argument: a\.json/);
    r = makeWrapper(MINIMAL, ['--out']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /--out needs a directory/);
});

test('without --out the app goes to build/<id> under the current directory', () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify(MINIMAL));
    const r = spawnSync(process.execPath, [SCRIPT, 'c.json'], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(path.join(dir, 'build/mysite/qml/harbour-mysite.qml')));
});

test('regenerating removes QML files that are no longer generated', () => {
    const r = generate(MINIMAL);
    fs.writeFileSync(path.join(r.out, 'qml/stale.qml'), '');
    const again = spawnSync(process.execPath, [SCRIPT, path.join(path.dirname(r.out), 'config.json'), '--out', r.out],
        { encoding: 'utf8' });
    assert.equal(again.status, 0, again.stderr);
    assert.ok(!fs.existsSync(path.join(r.out, 'qml/stale.qml')));
});

// ---- RPM (needs rpmbuild) ----

const HAVE_RPMBUILD = spawnSync('rpmbuild', ['--version']).status === 0;

test('--rpm builds a noarch RPM with the app files', { skip: !HAVE_RPMBUILD && 'rpmbuild not installed' }, () => {
    const dir = tmpDir();
    const cfgPath = path.join(dir, 'config.json');
    fs.writeFileSync(cfgPath, JSON.stringify(withConfig({ version: '1.2.3', summary: '100% %{name}' })));
    const out = path.join(dir, 'out');
    const r = spawnSync(process.execPath, [SCRIPT, cfgPath, '--out', out, '--rpm'], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const rpm = path.join(out, 'rpmbuild/RPMS/noarch/harbour-mysite-1.2.3-1.noarch.rpm');
    assert.ok(fs.existsSync(rpm), r.stdout);
    assert.equal(spawnSync('rpm', ['-qp', '--qf', '%{SUMMARY}', rpm], { encoding: 'utf8' }).stdout, '100% %{name}');
    const files = spawnSync('rpm', ['-qlp', rpm], { encoding: 'utf8' }).stdout.trim().split('\n');
    for (const f of [
        '/usr/share/applications/harbour-mysite.desktop',
        '/usr/share/harbour-mysite/qml/harbour-mysite.qml',
        '/usr/share/harbour-mysite/qml/pages/WebPage.qml',
        '/usr/share/harbour-mysite/qml/cover/CoverPage.qml',
        '/usr/share/harbour-mysite/qml/framescript.js',
        ...ICON_SIZES.map(s => `/usr/share/icons/hicolor/${s}x${s}/apps/harbour-mysite.png`),
        ...ICON_SIZES.map(s => `/usr/share/harbour-mysite/icons/${s}x${s}/harbour-mysite.png`),
    ]) assert.ok(files.includes(f), f);
});
