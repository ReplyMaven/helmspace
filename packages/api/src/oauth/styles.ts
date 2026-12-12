/** The web app's dark theme, inlined: these pages are server-rendered and the CSP allows no external stylesheet. */
export const STYLE = `
:root{color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;background:#0B0C0E;color:#ECEDEF;font:13px/1.45 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
a{color:#A1A4AB;text-decoration:none}a:hover{color:#ECEDEF}
button,input{font:inherit;color:inherit}
:focus-visible{outline:2px solid #5BC8F5;outline-offset:1px}
.split{min-height:100vh;display:grid;grid-template-columns:minmax(420px,5fr) 7fr}
.side-form{display:flex;flex-direction:column;min-height:100vh;padding:28px 40px}
.side-form .body{flex:1 1 auto;width:min(420px,100%);margin:0 auto;display:flex;flex-direction:column;justify-content:center;padding:48px 0}
.host{color:#6E717A;font-size:12px}
/* The aside mirrors the web app's sign-in page; keep the two in step. */
.auth-aside{position:relative;overflow:hidden;border-left:1px solid #1C1D21;background:#0A0B0D}
.auth-aside::before{content:'';position:absolute;inset:0;pointer-events:none;background:radial-gradient(50% 40% at 70% 62%,rgba(91,200,245,.06),transparent 70%)}
.stage{position:sticky;top:0;height:100vh;min-height:640px;display:flex;flex-direction:column;padding:clamp(56px,9vh,96px) 0 0 clamp(40px,5vw,80px);overflow:hidden}
.stage-copy{flex:none;padding-right:40px}
.stage-headline{margin:0;max-width:15ch;font-size:clamp(34px,3.4vw,52px);line-height:1.04;font-weight:500;letter-spacing:-.035em;color:#ECEDEF;text-wrap:balance}
.stage-lede{margin:18px 0 0;max-width:46ch;color:#A1A4AB;font-size:15px;line-height:1.6}
.stage-scene{position:relative;flex:1 1 auto;margin-top:clamp(32px,5vh,56px);min-height:380px}
.stage-win{position:absolute;left:0;top:0;width:940px;height:640px;display:grid;grid-template-columns:176px 1fr 200px;border:1px solid #1F2126;border-radius:12px;background:#0D0E11;overflow:hidden;box-shadow:0 40px 120px rgba(0,0,0,.55);-webkit-mask-image:linear-gradient(to bottom,#000 45%,transparent 92%);mask-image:linear-gradient(to bottom,#000 45%,transparent 92%);color:#858993;font-size:12px;line-height:1.5;user-select:none}
.stage-side{padding:14px 10px;border-right:1px solid #16171A;background:#0A0B0D;display:flex;flex-direction:column;gap:2px}
.stage-ws{display:flex;align-items:center;gap:8px;padding:2px 8px 12px;color:#C3C6CC;font-weight:500;white-space:nowrap;overflow:hidden}
.stage-ws .mark{width:16px;height:16px}
.stage-nav{display:flex;align-items:center;gap:9px;height:28px;padding:0 8px;border-radius:6px;color:#858993}
.stage-nav span{flex:1 1 auto}.stage-nav em{font-style:normal;color:#6E717A}
.stage-nav.on{background:#17181C;color:#C3C6CC}
.stage-group{padding:14px 8px 4px;color:#6E717A;font-size:11px}
.stage-dot{width:8px;height:8px;border-radius:3px;margin:0 3px;opacity:.8}
.stage-main{padding:18px 28px;display:flex;flex-direction:column;gap:6px;min-width:0}
.stage-crumbs{color:#6E717A;font-size:11px}.stage-crumbs span{margin:0 4px}
.stage-crumbs b{font-weight:400;font-family:'JetBrains Mono',ui-monospace,monospace;color:#858993}
.stage-title{margin-top:10px;color:#C3C6CC;font-size:19px;font-weight:500;letter-spacing:-.01em}
.stage-brief{margin:2px 0 8px;color:#858993;font-size:12.5px}
.stage-crit{display:flex;align-items:center;gap:9px;color:#858993}
.stage-box{width:13px;height:13px;border-radius:4px;border:1.5px solid #3A3D44;display:flex;align-items:center;justify-content:center}
.stage-box.on{background:#5A5E66;border-color:#5A5E66}
.stage-h{margin:18px 0 4px;color:#A1A4AB;font-weight:500}
.stage-act{display:flex;align-items:center;gap:10px;padding:4px 0}.stage-act.top{align-items:flex-start}
.stage-act b,.stage-meta b{color:#A1A4AB;font-weight:500}
.stage-av{flex:none;width:18px;height:18px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:9px;font-weight:600;color:#0B0C0E;background:#8B7CC9}
.stage-card{flex:1 1 auto;padding:8px 12px;border-radius:8px;background:#15161A;color:#858993}
.stage-meta{margin-bottom:2px;font-size:11px;color:#6E717A}
.stage-props{padding:18px 16px;border-left:1px solid #16171A;display:flex;flex-direction:column;gap:12px}
.stage-prop{display:grid;grid-template-columns:62px 1fr;align-items:center;gap:8px}
.stage-prop>span{color:#6E717A;font-size:11px}
.stage-prop b{display:flex;align-items:center;gap:7px;font-weight:400;color:#A1A4AB;min-width:0;white-space:nowrap}
.stage-prop b.att{color:#C9A35E}.stage-prop b.run{color:#9BDCF7}
.stage-float{position:absolute;right:clamp(16px,3vw,40px);top:132px;width:min(360px,62%);z-index:1;padding:14px 16px 12px;border:1px solid #3A3D44;border-radius:12px;background:rgba(22,23,27,.96);box-shadow:0 24px 64px rgba(0,0,0,.6),0 0 0 1px rgba(245,165,36,.06);color:#C3C6CC;font-size:13px;line-height:1.55;animation:stage-in .6s cubic-bezier(.2,.7,.2,1) .25s both}
.stage-float-head{display:flex;align-items:center;gap:8px;font-size:12px}
.stage-float-head b{color:#ECEDEF;font-weight:500}
.stage-hand{display:inline-flex;align-items:center;gap:5px;color:#F5C46B}
.stage-run{display:inline-flex;align-items:center;gap:6px;color:#9BDCF7}
.stage-when{margin-left:auto;color:#6E717A}
.stage-float p{margin:10px 0 12px}
.stage-term{width:min(440px,70%);padding:12px 16px 14px;background:rgba(14,15,18,.97)}
.stage-term pre{margin:10px 0 0;font:12px/1.7 'JetBrains Mono',ui-monospace,monospace;color:#C3C6CC;white-space:pre-wrap;word-break:break-word}
.stage-term .t-dim{color:#6E717A}
.stage-reply{height:32px;display:flex;align-items:center;padding:0 10px;border:1px solid #23252A;border-radius:8px;background:#0F1013;color:#6E717A;font-size:12px}
@keyframes stage-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.stage-float{animation:none}}
@media (max-height:780px){.stage{padding-top:40px}.stage-headline{font-size:clamp(30px,3vw,40px)}.stage-lede{margin-top:12px;font-size:14px}.stage-scene{margin-top:24px}}
.tile.xs{width:18px;height:18px;border-radius:5px;font-size:9px}.tile.s16{width:16px;height:16px;border-radius:5px;font-size:8.5px}.tile.s20{width:20px;height:20px;border-radius:6px;font-size:9.5px}
.sqs{flex:none;display:grid;grid-template-columns:repeat(3,3px);grid-auto-rows:3px;gap:1px}
.sqs i{display:block;background:#5BC8F5;border-radius:1px;animation:sq 1.1s ease-in-out infinite}
@keyframes sq{0%,60%,100%{opacity:.18}30%{opacity:1}}
@media (prefers-reduced-motion:reduce){.sqs i{animation:none;opacity:.7}}
@media (max-width:960px){.split{grid-template-columns:1fr}.auth-aside{display:none}.side-form{padding:20px 16px}}
.brand{display:flex;align-items:center;gap:8px;font-weight:500}
.mark{flex:none;width:20px;height:20px;display:flex}
h1{font-size:18px;font-weight:500;margin:0 0 6px;letter-spacing:-.01em}
h2{font-size:13px;font-weight:500;margin:0 0 10px}
p{margin:0 0 16px}
.lead{display:flex;flex-direction:column;gap:2px}.lead h1{margin:0}.lead p{margin:0}
.muted{color:#A1A4AB}.small{font-size:12px;color:#858993}.small strong{color:#C3C6CC;font-weight:500}
.error{color:#F7A1A4;margin:0 0 14px}
form{margin:0}
label.field{display:block;font-size:12px;color:#A1A4AB;margin:0 0 6px}
input[type=email],input[type=text],input[inputmode=numeric]{width:100%;height:36px;padding:0 12px;border:1px solid #23252A;border-radius:6px;background:#0B0C0E;color:#ECEDEF;margin:0 0 14px}
input::placeholder{color:#6E717A}
.row{display:flex;gap:8px}.row>*{flex:1}
button,a.button{height:36px;border-radius:6px;border:1px solid #23252A;background:transparent;color:#C3C6CC;font-weight:400;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:8px;text-decoration:none;padding:0 14px;white-space:nowrap}
button:hover{background:#17181C;color:#ECEDEF}
button.primary{background:#ECEDEF;color:#0B0C0E;border-color:#ECEDEF;font-weight:500}
button.primary:hover{background:#fff;border-color:#fff}
button.link{border:0;background:none;color:#A1A4AB;height:auto;padding:0;text-decoration:underline;text-underline-offset:2px}
button.link:hover{color:#ECEDEF;background:none}
footer{margin-top:20px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding-top:16px;border-top:1px solid #16171A}
.list{border-radius:10px;overflow:hidden;background:#111215}
.ws{display:flex;align-items:center;gap:14px;min-height:52px;padding:8px 14px 8px 16px;border-bottom:1px solid #17181B;color:#ECEDEF}
.ws:last-child{border-bottom:0}
.ws:hover{background:#15161A;color:#ECEDEF}
.ws span{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ws svg{flex:none;color:#858993}
.ws .ws-mark{flex:none;width:28px;height:28px;border-radius:8px;display:flex;align-items:center;justify-content:center;object-fit:cover;color:#0B0C0E;font-size:13px;font-weight:600}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;margin:0;padding:0;border:0;opacity:0}
.choices{border-radius:10px;overflow:hidden;background:#111215}
.choice{display:block;border-bottom:1px solid #17181B}
.choice:last-child{border-bottom:0}
.choice:has(input[name=assignee]:checked),.choice:has(input[name=agent]:checked),.choice:has(input[name=access]:checked){background:#15161A}
.pick{display:flex;align-items:center;gap:14px;min-height:58px;padding:8px 16px;cursor:pointer}
.pick:hover{background:#111215}
.pick .text{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}
.radio{flex:none;width:16px;height:16px;border-radius:50%;border:1.5px solid #3A3D44;display:flex;align-items:center;justify-content:center}
.radio::after{content:"";width:6px;height:6px;border-radius:50%;background:transparent}
input:checked+.radio{border-color:#ECEDEF;background:#ECEDEF}
input:checked+.radio::after{background:#0B0C0E}
input:focus-visible+.radio,input:focus-visible+.box,input:focus-visible+.app{outline:2px solid #5BC8F5;outline-offset:1px}
.toggle{display:flex;align-items:center;gap:12px;min-height:48px;padding:0 16px;border-radius:10px;background:#111215;cursor:pointer;color:#ECEDEF}
.toggle>span:first-child{flex:1 1 auto}
.track{flex:none;width:30px;height:18px;padding:2px;box-sizing:border-box;border-radius:999px;display:flex;background:#2A2C32}
.knob{width:14px;height:14px;border-radius:50%;background:#858993}
input:checked+.track{background:#2E8FB8;justify-content:flex-end}
input:checked+.track .knob{background:#ECEDEF}
input:focus-visible+.track{outline:2px solid #5BC8F5;outline-offset:2px}
.tile{flex:none;width:30px;height:30px;border-radius:8px;background:#202227;color:#ECEDEF;font-size:12px;font-weight:500;display:flex;align-items:center;justify-content:center;overflow:hidden}
.tile img{display:block;width:62%;height:62%}
.tile.sm{width:20px;height:20px;border-radius:6px;font-size:9.5px}
.tile.other{background:#2A2C32;color:#A1A4AB}
.tile.new{background:transparent;border:1px dashed #2A2C32;color:#858993}
.new-fields{display:flex;flex-direction:column;gap:10px;padding:0 16px 16px 90px}
.new-fields input[type=text]{margin:0}
.choice:not(:has(input[name=assignee]:checked)) .new-fields{display:none}
@media (max-width:480px){.pick{padding:8px 12px;gap:10px}.new-fields{padding:0 12px 14px}}
.apps{display:flex;flex-wrap:wrap;gap:6px;margin:0;padding:0;border:0}
.apps label{display:block;cursor:pointer}
.app{display:flex;align-items:center;gap:8px;height:32px;padding:0 10px 0 6px;border-radius:8px;background:#1A1B20;color:#A1A4AB}
.app:hover{color:#ECEDEF}
input:checked+.app{background:#26282E;color:#ECEDEF}
ul.perms{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:8px;color:#C3C6CC}
ul.perms li{display:flex;gap:10px;align-items:flex-start}
ul.perms li>svg{flex:none;margin-top:2px;color:#858993}
.check{display:flex;gap:10px;align-items:flex-start;cursor:pointer;color:#C3C6CC}
.check:hover{color:#ECEDEF}
.box{flex:none;margin-top:2px;width:14px;height:14px;border-radius:4px;border:1px solid #3A3D44;display:flex;align-items:center;justify-content:center}
.box svg{opacity:0}
input:checked+.box{background:#ECEDEF;border-color:#ECEDEF}
input:checked+.box svg{opacity:1}
.code{padding:14px 16px;border-radius:10px;background:#111215;font:14px/1.4 'JetBrains Mono',ui-monospace,monospace;color:#ECEDEF;word-break:break-all;user-select:all}
.notice{display:flex;gap:12px;align-items:flex-start}
.notice .tile{width:30px;height:30px;background:transparent;border:1px solid #3A1F22;color:#F7A1A4}
`;
