# sailfish-webwrappers

Turn a website into a Sailfish OS app. One small JSON file in, a native-looking
QML app (launcher icon, cover with reload/home actions, Sailjail sandbox) out,
packaged as a noarch RPM. No compiler needed: it runs on the phone itself with Node.js.

The app is a full-screen [Sailfish WebView](https://github.com/sailfishos/sailfish-components-webview)
(the Gecko engine the Sailfish browser uses) with its own cookie store, so you stay
logged in and it stays separate from your browser.

> **Unofficial.** These are not affiliated with or endorsed by Instagram/Meta, Slack,
> tastytrade, Interactive Brokers or anyone else. They only show the public website. Icons are plain
> coloured circles, not the services' logos.

## Examples

| Config | Site | Notes |
|---|---|---|
| [`examples/instafish.json`](examples/instafish.json) | Instagram | Mobile site. Works well. |
| [`examples/tastyfish.json`](examples/tastyfish.json) | tastytrade | Desktop site. |
| [`examples/ibkrweb.json`](examples/ibkrweb.json) | Interactive Brokers | Client Portal, mobile site. Login works with IBKR Mobile approval. IBKR allows one session per username, so logging in here logs out other IBKR web/API sessions. |
| [`examples/slackfish.json`](examples/slackfish.json) | Slack | Desktop client; slow and heavy on a phone, and Slack is dropping support for Gecko 115 (see below). Prefer the Android app if you have App Support. |

## Build and install (on the phone)

Needs Node.js 18+ and `rpm-build` (`sudo pkcon install rpm-build`).

```sh
node make-wrapper.js examples/instafish.json --rpm
sudo rpm -Uvh build/instafish/rpmbuild/RPMS/noarch/harbour-instafish-1.0.0-1.noarch.rpm
```

Uninstall with `sudo rpm -e harbour-instafish`. The first launch asks you to allow
the app's Sailjail permissions.

Without `--rpm` you just get the app files in `build/<id>/` (QML, icons, desktop file and
an RPM spec), e.g. to build the RPM elsewhere with
`rpmbuild -bb --define "_sourcedir $PWD/build/instafish" build/instafish/rpm/harbour-instafish.spec`.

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

| Key | Meaning |
|---|---|
| `id` | Lowercase letters/digits. The app becomes `harbour-<id>`. |
| `title` | Launcher name. |
| `url` | Start page. |
| `domains` | Sites (and their subdomains) that open inside the app. Links anywhere else open in the browser. Google, Apple and Microsoft sign-in pages are always allowed. |
| `color` | Icon colour. |
| `ua` | `"mobile"` (default), `"desktop"` or a full user-agent string. Some sites only work with one of them. |
| `version`, `summary` | Package version (default `1.0.0`) and description. |
| `permissions` | [Sailjail](https://docs.sailfishos.org/Develop/Apps/Sandboxing/) permissions. Default: `Internet`, `WebView`, `Audio`, `Pictures`, `Videos`, `Downloads`. Add e.g. `Camera`, `Microphone` if the site needs them. |
| `sandbox` | `false` to run without Sailjail. |

If your sign-in goes through another domain (company SSO, Okta, …), add it to `domains`,
otherwise the login page opens in the browser.

## How it works

`make-wrapper.js` writes a `WebViewPage` that loads the site with the chosen user agent,
keeps listed domains inside the app and hands other links to the browser. A frame script
injects [`common/polyfills.js`](common/polyfills.js) into every page before the site's own
scripts run, filling in JavaScript features the engine lacks (currently `Intl.Segmenter`,
which Slack needs).

## Limitations

- Sailfish OS 5.x ships **Gecko 115** (Firefox ESR 115). The wrapper reports a newer Firefox
  version, but sites that test for features can still refuse it, and more will over time.
  Slack, for example, shows an end-of-support warning. Polyfills help only for missing
  JavaScript APIs.
- No push notifications: the site only runs while the app is open.
- Heavy desktop web apps are slow on a phone.

## License

MIT
