# Security

`detangled app` and `detangled --open` run a local server that can call `git` and `gh`
with your credentials. It answers only to its own host name and only to the page it
served, through a token minted at each launch. With `--host`, a browser also needs a
pairing link. A way around any of that is a security bug. So is a way for the viewer to
send code to another host.

Please report vulnerabilities privately through
[GitHub's private vulnerability reporting](https://github.com/kikkupico/detangled-code/security/advisories/new),
not in a public issue. You should hear back within a few days.
