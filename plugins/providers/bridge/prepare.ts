// Exact bindings for the pinned upstream modules only. Never edit the original
// package files, and never allow a new release to revert to text-only markers.
const adapters = {
  codex: {
    from: "let s=i.translator.translateEvent(CQ(n,r)),c=s.some(",
    to:
      'if((n==="item/started"||n==="item/completed")&&r?.item?.type==="imageGeneration"){' +
      'r=await infCodexImage(n,r,i,params=>i.connection.request({method:"thread/images/read",params,resultSchema:ft,timeoutMs:5000}));' +
      "if(!r||et(e,t)!==i)return}" +
      "let s=i.translator.translateEvent(CQ(n,r)),c=s.some(",
    binding: "codexImage as infCodexImage",
  },
  acp: {
    from: `case"image":r.push({type:"text",text:\`[image attachment: \${n.url}]\`});break;`,
    to: 'case"image":r.push(infInlineImage(n.url,e.supportsImageInput));break;',
    binding: "imageBlock as infInlineImage",
  },
  "claude-code": {
    from: "let s=i9t(t.input);if(s===void 0)",
    to: "let s=infClaudeInput(t.input,i9t);if(s===void 0)",
    binding: "claudeInput as infClaudeInput",
  },
  pi: {
    from: `c.type==="image"?t.push(\`[Attached image: \${c.url}]\`):`,
    to: 'c.type==="image"?n.push(infInlineImage(c.url,true)):',
    binding: "imageBlock as infInlineImage",
  },
} as const;

function replaceOnce(id: string, source: string, from: string, to: string) {
  const start = source.indexOf(from);
  if (
    start < 0 ||
    source.indexOf(from, start + 1) >= 0 ||
    source.includes(to)
  ) {
    throw Error(`Unexpected provider image binding: ${id}`);
  }
  return source.slice(0, start) + to + source.slice(start + from.length);
}

export function injectInlineImages(id: keyof typeof adapters, source: string) {
  const { from, to, binding } = adapters[id];
  let bundle = replaceOnce(id, source, from, to);
  if (id === "codex") {
    bundle = replaceOnce(
      id,
      bundle,
      'return n!==null&&Ur(n,"0.145.0")>=0}a(o$,"initializeChild")',
      'e.infApps=n===null||Ur(n,"0.158.0")<0?"legacy":Ur(n,"0.159.0")<0?"installed":"scoped";return n!==null&&Ur(n,"0.145.0")>=0}a(o$,"initializeChild")',
    );
    bundle = replaceOnce(
      id,
      bundle,
      "let _=await RP({method:S,params:I,poolSelected:c,",
      "let infPolicy=await infCodexToolPolicy((method,params,timeoutMs)=>p.request({method,params,resultSchema:ft,timeoutMs}),p.infApps,e.cwd);" +
        "I.config={...I.config,...infPolicy.config};let _=await RP({method:S,params:I,poolSelected:c,",
    );
    bundle = replaceOnce(
      id,
      bundle,
      "R=_.thread.id;u.codexThreadId=R,",
      "R=_.thread.id;await infPolicy.verify?.(R);u.codexThreadId=R,",
    );
    bundle = replaceOnce(
      id,
      bundle,
      'type:"function",name:t.name,description:t.description,inputSchema:ue.parse(t.inputSchema)',
      'type:"function",name:t.name,description:t.description,deferLoading:t.alwaysListed===true?false:void 0,inputSchema:ue.parse(t.inputSchema)',
    );
    bundle = replaceOnce(
      id,
      bundle,
      'method:"turn/start",params:{threadId:s,input:await f$(r,c),',
      'method:"turn/start",params:{threadId:s,additionalContext:t.options.providerOptions?.infTurnContext,input:await f$(r,c),',
    );
    // The host normally substitutes its current native thread ID and strips
    // the tool namespace before forwarding. Check both on the original call.
    bundle = replaceOnce(
      id,
      bundle,
      "if(n===Vc.toolCall){let m=AQ.safeParse(r);",
      "if(n===Vc.toolCall){if(r?.threadId!==s.codexThreadId||r?.namespace!=null){i.result({success:false,contentItems:[]});return}let m=AQ.safeParse(r);",
    );
    bundle = `import { codexToolPolicy as infCodexToolPolicy } from "../codex-automations";\n${bundle}`;
  }
  if (id === "acp") {
    // The host collapses failures before session/prompt into one generic
    // message. Allow only our fixed capability error through this boundary.
    bundle = replaceOnce(
      id,
      bundle,
      'Rd(o,"ACP turn failed before the prompt was sent")',
      'Rd(o,a instanceof Error&&a.message==="image_input_unsupported"?"image_input_unsupported":"ACP turn failed before the prompt was sent")',
    );
  }
  const module = id === "codex" ? "codex-images" : "inline-images";
  return `import { ${binding} } from "../${module}";\n${bundle}`;
}
