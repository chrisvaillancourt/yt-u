// The bookmark only loads the real script, so fixes reach the phone without pasting a new bookmark.
// YouTube's CSP blocks <script src> from other sites but allows fetch and eval; its Trusted Types
// rule means the text has to go through a policy first, in browsers that have them.
export function bookmarklet(scriptUrl) {
  const code =
    `(async()=>{try{` +
    `const r=await fetch(${JSON.stringify(scriptUrl)},{cache:'no-cache'});` +
    `if(!r.ok)throw Error('HTTP '+r.status);` +
    `let c=await r.text();` +
    `if(window.trustedTypes)c=trustedTypes.createPolicy('yt-u',{createScript:s=>s}).createScript(c);` +
    `(0,eval)(c)` +
    `}catch(e){alert('Save video could not start: '+e.message)}})()`;
  return `javascript:${encodeURI(code)}`;
}
