# Browser runtime harness

Runs the real plugin module in a real browser engine (DOM + MutationObserver +
ES module loading), with Chrome APIs mocked.

From the repository root:

```sh
node -e "const h=require('http'),f=require('fs'),p=require('path');h.createServer((q,s)=>{const u=decodeURIComponent(q.url.split('?')[0]);const x=p.join(process.cwd(),u==='/'?'tests/auto-next/browser/harness.html':u);f.readFile(x,(e,d)=>{if(e){s.writeHead(404);s.end();return}s.writeHead(200,{'Content-Type':x.endsWith('.mjs')||x.endsWith('.js')?'text/javascript':'text/html'});s.end(d)})}).listen(8791)"
```

Open `http://127.0.0.1:8791/`. Expected output:

```
PASS module import
PASS natural EOF sends one message
PASS message has cmd/url/currentUrl
PASS manual Stop sends nothing
PASS resume flag consumed
PASS resume clicked speaker once
PASS no flag means no autoplay
DONE
```

This is a runtime check of the plugin logic, **not** a full extension UAT.
Loading the unpacked extension in Brave/Chrome and verifying an actual chapter
transition is still required.
