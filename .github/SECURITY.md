# Security policy

Emanate's whole design rests on a few promises, and a security problem here is anything that breaks one of them:

- the app reads, copies or changes the browser profile you really use;
- the app's own process makes a network connection that the README does not describe;
- a persona clicks an advertisement, submits a form, signs in, solves a bot check, or downloads a file;
- a web page can reach the app's window (through its bridge, a new window, or a script), or the window loads something from the network;
- a model's answer drives the browser, or something intimate gets into a persona;
- a tracked file gives away a key, a token, a home-network address, or a user name in a path.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting for this repository: the **Security** tab, then **Report a vulnerability**. Please do not open a public issue for anything that would let someone do one of the above. You can expect an answer within a week.

Only the latest release is supported.

## By design

- While a session or a check runs, the browser Emanate launches has a debugging port, on `127.0.0.1` only, with a number chosen at random. It is how Emanate drives the real browser. Another program running under your Windows account could connect to it during that time and control that browser window. It is closed when the browser exits, and it is not the browser profile you use yourself.
- The builds are not code-signed. Windows says so the first time one runs.
- The sites the personas read, and the browsers themselves, are outside what this project can secure.
