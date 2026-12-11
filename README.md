# sailfish-webwrappers

Turn a website into a Sailfish OS app from one small JSON config.

The generator writes a native-looking QML app (launcher icon, cover with reload/home actions,
Sailjail sandbox) and packages it as a noarch RPM. No compiler needed: it runs on the phone
itself with Node.js.

The app is a full-screen [Sailfish WebView](https://github.com/sailfishos/sailfish-components-webview)
(the Gecko engine the Sailfish browser uses) with its own cookie store, so you stay logged in
and it stays separate from your browser.

Unofficial: these are not affiliated with or endorsed by Instagram/Meta, Interactive Brokers
or anyone else. They only show the public website. Icons are plain coloured circles, not the
services' logos.

## Examples

| Config | Site | Notes |
|---|---|---|
| [`examples/instafish.json`](examples/instafish.json) | Instagram | Mobile site. Works well. |
| [`examples/ibkrweb.json`](examples/ibkrweb.json) | Interactive Brokers | Client Portal, mobile site. Login works with IBKR Mobile approval. IBKR allows one session per username, so logging in here logs out other IBKR web/API sessions. |
| [`examples/claudefish.json`](examples/claudefish.json) | Claude | Mobile site, 125% zoom, microphone allowed for voice input. |
| [`examples/facefish.json`](examples/facefish.json) | Facebook | Mobile site (m.facebook.com), 125% zoom. |
| [`examples/icloudfish.json`](examples/icloudfish.json) | iCloud | Mobile site (Mail, Photos, Drive, Notes, Find My). Apple sign-in not yet verified on Gecko 115; try `"ua": "desktop"` if it is refused. |

## Build and install (on the phone)

Needs Node.js 18+ and `rpm-build` (`sudo pkcon install rpm-build`).

```sh
node make-wrapper.js examples/instafish.json --rpm
sudo rpm -Uvh build/instafish/rpmbuild/RPMS/noarch/harbour-instafish-1.3.1-1.noarch.rpm
```

Uninstall with `sudo rpm -e harbour-instafish`. The first launch asks you to allow the app's
Sailjail permissions.

Without `--rpm` you just get the app files in `build/<id>/` (QML, icons, desktop file and an
RPM spec), e.g. to build the RPM elsewhere with:

```sh
rpmbuild -bb --define "_sourcedir $PWD/build/instafish" build/instafish/rpm/harbour-instafish.spec
```

Command line options:

| Option | Meaning |
|---|---|
| `--out DIR` | Output directory (default `build/<id>`). |
| `--rpm` | Also build the noarch RPM with `rpmbuild` (result in `DIR/rpmbuild/RPMS/noarch/`). |

## Make your own

```json
{
    "id": "mysite",
    "title": "My Site",
    "url": "https://example.com/",
    "ua": "mobile",
    "domains": ["example.com", "examplecdn.net"],
    "color": "#3366cc"
}
```

Required keys:

| Key | Meaning |
|---|---|
| `id` | Lowercase letters/digits. The app becomes `harbour-<id>`. |
| `title` | Launcher name. |
| `url` | Start page. |
| `domains` | Sites (and their subdomains) that open inside the app. Links anywhere else open in the browser. Google, Apple and Microsoft sign-in pages are always allowed. |
| `color` | Icon colour. |

Optional keys:

| Key | Meaning |
|---|---|
| `ua` | `"mobile"` (default), `"desktop"` or a full user-agent string. Some sites only work with one of them. |
| `version`, `summary` | Package version (default `1.0.0`) and description. |
| `permissions` | [Sailjail](https://docs.sailfishos.org/Develop/Apps/Sandboxing/) permissions. Default: `Internet`, `WebView`, `Audio`, `Pictures`, `Videos`, `Downloads`. Add e.g. `Camera`, `Microphone` if the site needs them. |
| `sandbox` | `false` to run without Sailjail. |
| `theme` | `"dark"` (default), `"light"` or `"system"`. Makes sites that support `prefers-color-scheme` show their dark (or light) theme. `"system"` leaves it to the engine. |
| `prefs` | Extra Gecko prefs, e.g. `{"media.autoplay.default": 5}`. Merged over the built-in defaults and the `theme` prefs (see below); set one to `null` to keep the engine's own value. Float prefs are written as strings. |
| `zoom` | Page zoom, e.g. `1.25` for 125% (default `1`). Scales the whole page, like browser zoom. |
| `keepalive` | Minutes (1 to 720). While the app is in the background, reload the page this often, so a site's idle logout timer restarts. Off by default. It only runs while the app is running, and it can't beat a fixed session limit. |

If your sign-in goes through another domain (company SSO, Okta, ...), add it to `domains`,
otherwise the login page opens in the browser.

## How it works

`make-wrapper.js` writes a `WebViewPage` that loads the site with the chosen user agent, keeps
listed domains inside the app and hands other links to the browser. A frame script injects
[`common/polyfills.js`](common/polyfills.js) into every page before the site's own scripts run,
filling in JavaScript features the engine lacks (currently `Intl.Segmenter`, which some chat
apps need).

### Dark mode

By default every wrapper (`"theme": "dark"`) asks Gecko for a dark colour scheme. Two prefs do this:

| Pref | Value |
|---|---|
| `layout.css.prefers-color-scheme.content-override` | `0` (dark) | Makes the page's `prefers-color-scheme: dark` CSS match, so sites that ship a dark theme switch to it. |
| `ui.systemUsesDarkTheme` | `1` | The same request for Gecko's own UI chrome and for sites that read it directly. |

`"theme": "light"` sets the opposite values (`1` / `0`) to force a light theme; `"theme": "system"` sets neither and leaves the choice to the engine. Sites without a dark theme are unaffected and stay light either way. Both prefs are overridable through `prefs` (or removed with `null`), which is merged after them.

### Scrolling defaults

Every wrapper sets Gecko prefs that the Sailfish engine ships with slow values:

| Pref | Wrapper | Sailfish | Why |
|---|---|---|---|
| `apz.content_response_timeout` | `100` | 600 ms | Before scrolling, Gecko asks the page whether it wants to cancel the touch. On script-heavy sites the page's main thread is busy, so the scroll froze for up to 0.6 s at touch-down. |
| `layout.css.touch_action.enabled` | `true` | off | Lets pages declare in CSS that they don't block scrolling, so Gecko can skip that wait. |
| `apz.y_skate_size_multiplier` / `apz.y_stationary_size_multiplier` | `3.0` | 1.5 / 1.8 | How far beyond the screen Gecko paints. With the small area, fast flings outran painting and showed black blocks; on Instagram, screenshots taken mid-fling went from up to fully black to at most a thin strip. |

Measured on Instagram (90 Hz phone, scripted flings): new frames in the first half-second of a
fling went from ~50% to ~86% of vsyncs, and the 0.5-0.6 s freezes at touch-down went away.
Drag (finger still down) is unchanged: touch moves still pass through the page's main thread.

## Limitations

- Sailfish OS 5.x ships Gecko 115 (Firefox ESR 115). The wrapper reports a newer Firefox
  version, but sites that test for features can still refuse it, and more will over time. Some
  sites show an end-of-support warning. Polyfills help only for missing JavaScript APIs.
- No push notifications: the site only runs while the app is open.
- Heavy desktop web apps are slow on a phone.

## Development

The tests use Node's built-in test runner (Node.js 22 or newer, no dependencies). They generate
every example and a set of temporary configs and check the QML, frame script, icons, desktop
file, spec and config validation, plus `common/polyfills.js`. The RPM test runs only when
`rpmbuild` is installed.

```sh
node --test
```

## Contributing

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/):
`<type>(<optional scope>): <summary>`. Types: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`,
`build`, `ci`, `chore`, `revert`. Add `!` after the type for a breaking change (see `AGENTS.md`).
Body lines are at most 100 characters.

Enable the local hooks once per clone:

```sh
git config core.hooksPath .githooks
```

`pre-commit` runs the tests and blocks a failing commit; `commit-msg` rejects a subject line that
is not a Conventional Commit.

CI checks on every pull request and on pushes to `main`:

| Check | What |
|---|---|
| `lint` | actionlint over `.github/workflows`, `node --check` on the JavaScript |
| `test` | `node --test` |
| `commit-lint` | commitlint (`@commitlint/config-conventional`, `commitlint.config.js`) on each new non-merge commit |
| `pr-title` | Pull request title is a Conventional Commit |

On a pushed `v*` tag the `rpm` job builds the example RPMs after `lint` and `test` pass and
attaches them to the GitHub release; it can also be run by hand from the Actions tab.
Third-party actions are pinned by commit SHA.

## License

PolyForm Noncommercial 1.0.0: you may use, change and share this for any
noncommercial purpose - your own phone, research, teaching, a club or a charity.
You may not sell it, put it to commercial use, or sublicense it. Code taken
from elsewhere keeps its own license.

<https://polyformproject.org/licenses/noncommercial/1.0.0>
