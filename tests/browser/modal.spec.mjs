import { test, expect } from './coverage-fixture.mjs';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/browser/fixture.html');
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
});

test('native modal focus wraps, Escape closes and original focus and scroll values return', async ({ page }) => {
  await page.locator('#opener').focus();
  await page.evaluate(async () => {
    document.documentElement.style.setProperty('overflow-x', 'auto', 'important');
    document.body.style.setProperty('overflow-y', 'scroll');
    window.a = window.create();
    await window.a.controller.open();
  });
  const dialog = page.locator('#dialog-1');
  await expect(dialog).toHaveAttribute('data-state', 'open');
  await expect(dialog.getByRole('textbox')).toBeFocused();
  await dialog.getByRole('button', { name: 'Last' }).focus();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Last' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveAttribute('open', '');
  await expect(page.locator('#opener')).toBeFocused();
  expect(await page.evaluate(() => ({
    x: document.documentElement.style.getPropertyValue('overflow-x'),
    priority: document.documentElement.style.getPropertyPriority('overflow-x'),
    y: document.body.style.getPropertyValue('overflow-y'),
    events: window.a.events.map(event => event.type),
  }))).toEqual({ x: 'auto', priority: 'important', y: 'scroll', events: ['open', 'after-open', 'close', 'after-close'] });
});

test('guarded Escape and backdrop gestures share the controller policy', async ({ page }) => {
  await page.evaluate(async () => {
    window.guardReasons = [];
    window.a = window.create({ beforeClose: ({reason}) => {
      window.guardReasons.push(reason);
      return new Promise(resolve => { window.approve = resolve; });
    } });
    await window.a.controller.open();
  });
  const dialog = page.locator('#dialog-1');
  await expect(dialog).toHaveAttribute('data-state', 'open');
  await page.keyboard.press('Escape');
  await expect(dialog.locator('section')).toHaveAttribute('aria-busy', 'true');
  await expect.poll(() => page.evaluate(() => window.guardReasons)).toEqual(['escape']);
  await page.evaluate(() => window.approve(false));
  await expect(dialog.locator('section')).not.toHaveAttribute('aria-busy', 'true');
  await expect(dialog).toHaveAttribute('open', '');
  // A drag that starts inside must not count as a backdrop dismissal.
  const box = await dialog.locator('section').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(2, 2);
  await page.mouse.up();
  await expect(dialog.locator('section')).not.toHaveAttribute('aria-busy', 'true');
  expect(await page.evaluate(() => window.guardReasons)).toEqual(['escape']);
  expect(await page.evaluate(() => window.a.controller.getSnapshot())).toEqual({open:true,phase:'open',pending:false});
  await page.mouse.click(2, 2);
  await expect(dialog.locator('section')).toHaveAttribute('aria-busy', 'true');
  await expect.poll(() => page.evaluate(() => window.guardReasons)).toEqual(['escape','backdrop']);
  await page.evaluate(() => window.approve(true));
  await expect(dialog).not.toHaveAttribute('open', '');
  expect(await page.evaluate(() => window.a.events)).toEqual([
    {type:'open'},{type:'after-open'},{type:'close-prevented',reason:'escape'},
    {type:'close',reason:'backdrop'},{type:'after-close',reason:'backdrop'},
  ]);
});

test('closing a lower sibling does not steal focus or unlock the top sibling', async ({ page }) => {
  await page.evaluate(async () => {
    window.a = window.create();
    window.b = window.create();
    await window.a.controller.open();
    await window.b.controller.open();
  });
  await expect(page.locator('#dialog-2')).toHaveAttribute('data-state', 'open');
  await expect(page.locator('#dialog-2 input')).toBeFocused();
  await page.evaluate(() => window.a.controller.close());
  await expect(page.locator('#dialog-1')).not.toHaveAttribute('open', '');
  await expect(page.locator('#dialog-2 input')).toBeFocused();
  expect(await page.evaluate(() => document.body.style.getPropertyValue('overflow-y'))).toBe('hidden');
  await page.evaluate(() => window.b.controller.close());
  await expect(page.locator('#dialog-2')).not.toHaveAttribute('open', '');
  expect(await page.evaluate(() => document.body.style.getPropertyValue('overflow-y'))).toBe('');
});

test('nested modal waits for its ancestor and closes synchronously with it', async ({ page }) => {
  await page.evaluate(async () => {
    window.a = window.create();
    window.b = window.create({ initialOpen: true, beforeClose: () => false }, window.a.panel);
  });
  await expect(page.locator('#dialog-2')).not.toHaveAttribute('open', '');
  await page.evaluate(() => window.a.controller.open());
  await expect(page.locator('#dialog-2')).toHaveAttribute('data-state', 'open');
  await expect(page.locator('#dialog-2 input')).toBeFocused();
  await page.evaluate(() => window.a.controller.close());
  await expect(page.locator('#dialog-1')).not.toHaveAttribute('open', '');
  await expect(page.locator('#dialog-2')).not.toHaveAttribute('open', '');
  expect(await page.evaluate(() => window.b.events.at(-1).reason)).toBe('ancestor');
});

test('external native close, destroy and remount release listeners and DOM resources', async ({ page }) => {
  await page.evaluate(async () => {
    window.a = window.create({ initialOpen: true });
    window.a.dialog.close();
  });
  await expect(page.locator('#dialog-1')).toHaveAttribute('data-state', 'closed');
  expect(await page.evaluate(() => window.a.events.at(-1).reason)).toBe('native');
  await page.evaluate(async () => {
    await window.a.controller.open();
    window.a.binding.destroy();
    window.a.binding.destroy();
  });
  const dialog=page.locator('#dialog-1');
  await expect(dialog).not.toHaveAttribute('open', '');
  expect(await page.evaluate(() => document.body.style.getPropertyValue('overflow-y'))).toBe('');
  await expect(dialog).not.toHaveAttribute('aria-modal');
  await expect(dialog.locator('section')).not.toHaveAttribute('tabindex');
  const before=await page.evaluate(()=>window.a.events.slice());
  await page.evaluate(async()=>{
    const {mountDialog}=await import('/dist/index.js');
    window.remountEvents=[];
    window.remounted=mountDialog(window.a.dialog,{onEvent:event=>window.remountEvents.push(event)});
    await window.remounted.controller.open();
  });
  await expect(dialog).toHaveAttribute('data-state','open');
  await expect(dialog.getByRole('textbox',{name:'Name'})).toBeFocused();
  expect(await page.evaluate(()=>window.a.dialog.querySelector('input')===window.a.input)).toBe(true);
  await dialog.getByRole('button',{name:'Close',exact:true}).click();
  await expect(dialog).not.toHaveAttribute('open','');
  expect(await page.evaluate(()=>window.a.events)).toEqual(before);
  expect(await page.evaluate(()=>window.remountEvents)).toEqual([
    {type:'open'},{type:'after-open'},{type:'close',reason:'button'},{type:'after-close',reason:'button'},
  ]);
  await page.evaluate(()=>{window.remounted.destroy();window.remounted.destroy();});
  await expect(dialog).toBeAttached();
  await expect(dialog).not.toHaveAttribute('aria-modal');
  expect(await page.evaluate(()=>document.body.style.getPropertyValue('overflow-y'))).toBe('');
});

test('a closing animation retains the native top layer and reopening cancels stale completion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(async () => {
    window.a = window.create();
    window.a.dialog.style.setProperty('--palm-dialog-motion-duration', '350ms');
    await window.a.controller.open();
  });
  await expect(page.locator('#dialog-1')).toHaveAttribute('data-state', 'open');
  await expect(page.locator('#dialog-1:modal')).toHaveCount(1);
  await page.evaluate(() => window.a.controller.close());
  await expect(page.locator('#dialog-1')).toHaveAttribute('data-state', 'closing');
  await expect(page.locator('#dialog-1:modal')).toHaveCount(1);
  await expect(page.locator('#dialog-1')).toHaveAttribute('open', '');
  await page.evaluate(() => window.a.controller.open());
  await expect(page.locator('#dialog-1')).toHaveAttribute('data-state', 'open');
  await expect(page.locator('#dialog-1:modal')).toHaveCount(1);
  expect(await page.evaluate(() => window.a.events.some(event => event.type === 'after-close'))).toBe(false);
});

test('Vanilla host renders safe text and custom content shares guarded programmatic result', async ({ page }) => {
  await page.evaluate(() => {
    window.host = window.mountModalHost(document.body);
    window.handle = window.host.service.open({ title: 'Edit', content: '<img src=x onerror=alert(1)>' });
  });
  const dialog = page.getByRole('dialog', { name: 'Edit' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('<img src=x onerror=alert(1)>');
  await expect(dialog.locator('img')).toHaveCount(0);
  await page.evaluate(() => {
    window.rendered=0;window.cleaned=0;
    window.guardAllowed=false;window.guardReasons=[];window.closeAttempts=[];window.settled=false;
    void window.handle.closed.then(()=>{window.settled=true;});
    window.handle.update({ title: 'Updated', beforeClose({reason}) {
      window.guardReasons.push(reason);
      return window.guardAllowed;
    }, render(container, context) {
      window.rendered++;
      const button = document.createElement('button');
      button.textContent = 'Save';
      button.onclick = () => { void context.close(42).then(result=>window.closeAttempts.push(result)); };
      container.append(button);
      return () => { window.cleaned = (window.cleaned || 0) + 1; };
    } });
  });
  const save=page.getByRole('button',{name:'Save'});
  await expect(save).toBeVisible();
  const original=await save.elementHandle();
  try{
    await page.evaluate(()=>window.handle.update({title:'Renamed'}));
    await expect(page.getByRole('dialog',{name:'Renamed'})).toBeVisible();
    expect(await save.evaluate((node,initial)=>node===initial,original)).toBe(true);
    expect(await page.evaluate(()=>({rendered,cleaned}))).toEqual({rendered:1,cleaned:0});
    await save.click();
    await expect.poll(()=>page.evaluate(()=>window.closeAttempts)).toEqual([false]);
    await expect(page.getByRole('dialog',{name:'Renamed'})).toBeVisible();
    await expect(page.locator('dialog:modal')).toHaveCount(1);
    expect(await page.evaluate(()=>({guardReasons,settled,cleaned}))).toEqual({guardReasons:['programmatic'],settled:false,cleaned:0});
    expect(await save.evaluate((node,initial)=>node===initial,original)).toBe(true);
    await page.evaluate(()=>{window.guardAllowed=true;});
    await save.click();
  }finally{await original.dispose();}
  await expect.poll(()=>page.evaluate(()=>window.closeAttempts)).toEqual([false,true]);
  expect(await page.evaluate(()=>window.guardReasons)).toEqual(['programmatic','programmatic']);
  expect(await page.evaluate(() => window.handle.closed)).toEqual({ reason: 'programmatic', value: 42 });
  await expect(page.getByRole('dialog', { name: 'Renamed' })).toHaveCount(0);
  expect(await page.evaluate(() => window.cleaned)).toBe(1);
});

test('host owns independent entries and resolves outstanding results on teardown', async ({ page }) => {
  await page.evaluate(() => {
    window.host = window.mountModalHost(document.body);
    window.first = window.host.service.open({ title: 'First' });
    window.second = window.host.service.open({ title: 'Second', side: 'right' });
  });
  await expect(page.getByRole('dialog', { name: 'Second' })).toBeVisible();
  await page.evaluate(() => window.host.destroy());
  expect(await page.evaluate(async () => [await window.first.closed, await window.second.closed])).toEqual([{ reason: 'dispose', value: undefined }, { reason: 'dispose', value: undefined }]);
  await expect(page.locator('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => document.body.style.getPropertyValue('overflow-y'))).toBe('');
});

test('service disposal cleans every native entry even when one custom cleanup throws', async ({ page }) => {
  await page.evaluate(() => {
    window.host = window.mountModalHost(document.body);
    window.cleanupErrors = [];
    window.first = window.host.service.open({
      title: 'Throws',
      render() { return () => { throw new Error('custom cleanup'); }; },
      onEvent(event) { if (event.type === 'error') window.cleanupErrors.push(String(event.error)); },
    });
    window.second = window.host.service.open({ title: 'Other' });
  });
  await expect(page.getByRole('dialog', { name: 'Other' })).toBeVisible();
  await page.evaluate(() => window.host.service.dispose());
  await expect(page.locator('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => document.body.style.getPropertyValue('overflow-y'))).toBe('');
  expect(await page.evaluate(() => window.cleanupErrors)).toEqual(['Error: custom cleanup']);
  expect(await page.evaluate(async () => [(await window.first.closed).reason, (await window.second.closed).reason])).toEqual(['dispose', 'dispose']);
});

test('native service footer is separate from scrollable content and releases its renderer on update and close', async ({page}) => {
  await page.setViewportSize({width:390,height:640});
  await page.evaluate(() => {
    window.host=window.mountModalHost(document.body);
    window.footerCleanups=0;
    window.handle=window.host.service.open({title:'With footer',render(content){
      const field=document.createElement('input');field.setAttribute('aria-label','Name');content.append(field);
      for(let i=0;i<30;i++){const paragraph=document.createElement('p');paragraph.textContent='Content section '+(i+1);content.append(paragraph);}
    },renderFooter(footer,context){
      const action=document.createElement('button');action.textContent='Confirm';action.onclick=()=>context.close('ok');footer.append(action);
      return ()=>{window.footerCleanups++;};
    }});
  });
  const dialog=page.getByRole('dialog',{name:'With footer'});
  await expect(dialog.locator('.palm-ui-dialog__panel > .palm-ui-dialog__footer')).toBeVisible();
  await expect(dialog.locator('.palm-ui-dialog__body button')).toHaveCount(0);
  await expect(dialog.locator('.palm-ui-dialog__close svg')).toHaveCount(1);
  const footer=dialog.locator('footer'), body=dialog.locator('.palm-ui-dialog__body');
  const before=await footer.boundingBox();
  expect(before).not.toBeNull();
  expect(await body.evaluate(node=>node.scrollHeight>node.clientHeight)).toBe(true);
  await body.evaluate(node=>{node.scrollTop=node.scrollHeight;});
  await expect.poll(()=>body.evaluate(node=>node.scrollTop)).toBeGreaterThan(0);
  const after=await footer.boundingBox();
  expect(after).not.toBeNull();
  expect(Math.abs(after.y-before.y)).toBeLessThanOrEqual(1);
  expect(after.y+after.height).toBeLessThanOrEqual(641);
  await expect(dialog.getByRole('button',{name:'Confirm'})).toBeInViewport();
  await page.evaluate(()=>window.handle.update({renderFooter:undefined}));
  await expect(dialog.locator('footer')).toHaveCount(0);
  expect(await page.evaluate(()=>window.footerCleanups)).toBe(1);
  await page.evaluate(()=>window.handle.update({renderFooter(footer,context){const button=document.createElement('button');button.textContent='Confirm';button.onclick=()=>context.close('ok');footer.append(button);return()=>{window.footerCleanups++;};}}));
  await dialog.getByRole('button',{name:'Confirm'}).click();
  expect(await page.evaluate(()=>window.handle.closed)).toEqual({reason:'programmatic',value:'ok'});
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(()=>window.footerCleanups)).toBe(2);
});

test('host destruction during initial rendering releases the unregistered entry and late cleanup', async ({page}) => {
  const result=await page.evaluate(async()=>{
    const host=window.mountModalHost(document.body);
    let contentCleanups=0,footerCalls=0;
    const handle=host.service.open({title:'Self disposing',render(content){
      content.append('Owned text');host.destroy();
      return ()=>{contentCleanups++};
    },renderFooter(){footerCalls++}});
    return {result:await handle.closed,contentCleanups,footerCalls,remaining:document.querySelectorAll('dialog').length,locked:document.body.style.overflowY};
  });
  expect(result).toEqual({result:{reason:'dispose',value:undefined},contentCleanups:1,footerCalls:0,remaining:0,locked:''});
});
test('reentrant host destruction during footer replacement releases the new footer exactly once',async({page})=>{
  const result=await page.evaluate(async()=>{
    const host=window.mountModalHost(document.body);
    const cleanup=[];
    const handle=host.service.open({title:'Edit',render(){return ()=>cleanup.push('body')},renderFooter(){return ()=>cleanup.push('old footer')}});
    handle.update({renderFooter(){host.destroy();return ()=>cleanup.push('new footer')}});
    host.destroy();
    return {result:await handle.closed,cleanup,remaining:document.querySelectorAll('dialog').length,locked:document.body.style.overflowY};
  });
  expect(result).toEqual({result:{reason:'dispose',value:undefined},cleanup:['old footer','body','new footer'],remaining:0,locked:''});
});

for (const mode of ['open','closed']) {
  test('modal cycles local focus and restores the opener in '+mode+' nested shadow roots', async ({page}) => {
    await page.evaluate(async mode => {
      const outer=document.createElement('div');document.body.prepend(outer);
      const inner=document.createElement('div');outer.attachShadow({mode:'closed'}).append(inner);
      const root=inner.attachShadow({mode}),opener=document.createElement('button');
      opener.textContent='Shadow opener';root.append(opener);opener.focus();
      const a=window.create({},root);await a.controller.open();
      window.shadowModal={outer,root,opener,a};
    },mode);
    const focus=()=>page.evaluate(()=>{
      const {root,opener,a}=window.shadowModal;
      return root.activeElement===a.input?'input':root.activeElement===a.end?'last':root.activeElement===a.close?'close':root.activeElement===opener?'opener':'other';
    });
    try {
      expect(await focus()).toBe('input');
      await page.keyboard.press('Tab');expect(await focus()).toBe('last');
      await page.keyboard.press('Tab');expect(await focus()).toBe('close');
      await page.keyboard.press('Shift+Tab');expect(await focus()).toBe('last');
      await page.keyboard.press('Escape');
      await expect.poll(focus).toBe('opener');
      await page.evaluate(async()=>{const {a}=window.shadowModal;await a.controller.open();a.end.focus();a.binding.update({focusTrap:false});});
      expect(await focus()).toBe('last');
      await page.evaluate(async()=>{const {a}=window.shadowModal;await a.controller.close();});
      expect(await focus()).toBe('opener');
    } finally {await page.evaluate(()=>{const {a,outer}=window.shadowModal;a.binding.destroy();outer.remove();});}
  });
}

for (const mode of ['open','closed']) {
 test('nested dialogs across shadow boundaries return to the parent opener and close descendants in '+mode+' roots',async({page})=>{
  const result=await page.evaluate(async mode=>{
   const outer=document.createElement('div');document.body.prepend(outer);
   const tree=outer.attachShadow({mode}),opener=document.createElement('button');opener.textContent='Open';tree.append(opener);opener.focus();
   const a=window.create({},tree);
   const inner=document.createElement('div');a.panel.append(inner);
   const childTree=inner.attachShadow({mode:'closed'}),childOpener=document.createElement('button');childOpener.textContent='Child';childTree.append(childOpener);
   const b=window.create({},childTree);
   try{
    await a.controller.open();childOpener.focus();
    await b.controller.open();
    const childFocused=childTree.activeElement===b.input;
    await b.controller.close();
    const parentRestored=a.dialog.open&&!b.dialog.open&&childTree.activeElement===childOpener;
    const locked=document.body.style.overflowY==='hidden';
    await b.controller.open();await a.controller.close();
    const closed=!a.dialog.open&&!b.dialog.open&&b.events.at(-1)?.reason==='ancestor';
    const restored=tree.activeElement===opener;
    return {childFocused,parentRestored,locked,closed,restored,unlocked:document.body.style.overflowY===''};
   } finally {b.binding.destroy();a.binding.destroy();outer.remove();}
  },mode);
  expect(result).toEqual({childFocused:true,parentRestored:true,locked:true,closed:true,restored:true,unlocked:true});
 });
}

test('dialog accepts composed initial focus and close action inside an open shadow descendant',async({page})=>{
 const result=await page.evaluate(async()=>{
  const a=window.create();a.binding.destroy();
  const host=document.createElement('div');a.panel.append(host);
  const root=host.attachShadow({mode:'open'}),button=document.createElement('button');
  button.textContent='Close from nested root';button.dataset.modalClose='';root.append(button);
  const {mountDialog}=await import('/dist/index.js');
  const binding=mountDialog(a.dialog,{initialFocus:()=>button,focusTrap:false});
  try {
   await binding.controller.open();const focused=root.activeElement===button;
   button.click();await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
   return {focused,closed:!a.dialog.open};
  }finally{binding.destroy();a.dialog.remove();}
 });
 expect(result).toEqual({focused:true,closed:true});
});

test('mount rejects an already open native dialog without taking ownership', async ({page})=>{
  const result=await page.evaluate(async()=>{
    const {mountDialog}=await import('/dist/index.js');
    const a=window.create();a.binding.destroy();
    a.dialog.show();
    let rejected=false;
    try{const unexpected=mountDialog(a.dialog);unexpected.destroy();}
    catch(error){rejected=error instanceof Error;}
    const unchanged=a.dialog.open&&!a.dialog.hasAttribute('aria-modal');
    a.dialog.close();
    const binding=mountDialog(a.dialog);
    try{
      await binding.controller.open();
      return {rejected,unchanged,modal:a.dialog.matches(':modal')};
    }finally{binding.destroy();a.dialog.remove();}
  });
  expect(result).toEqual({rejected:true,unchanged:true,modal:true});
});

test('duplicate binding is rejected and the original binding remains usable',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {mountDialog}=await import('/dist/index.js');
    const a=window.create();
    try{
      let rejected=false;
      try{const unexpected=mountDialog(a.dialog);unexpected.destroy();}
      catch(error){rejected=error instanceof Error;}
      await a.controller.open();
      return {rejected,modal:a.dialog.matches(':modal'),owner:a.binding.controller===a.controller};
    }finally{a.binding.destroy();a.dialog.remove();}
  });
  expect(result).toEqual({rejected:true,modal:true,owner:true});
});

test('mount rejects a panel belonging to a nested dialog and leaves valid markup mountable',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {mountDialog}=await import('/dist/index.js');
    const a=window.create(),b=window.create({},a.panel);
    b.binding.destroy();a.binding.destroy();
    let rejected=false;
    try{const unexpected=mountDialog(a.dialog,{panel:b.panel});unexpected.destroy();}
    catch(error){rejected=error instanceof Error;}
    const unchanged=!a.dialog.hasAttribute('aria-modal')&&!b.panel.hasAttribute('tabindex');
    const valid=mountDialog(a.dialog,{panel:a.panel});
    try{await valid.controller.open();return {rejected,unchanged,modal:a.dialog.matches(':modal')};}
    finally{valid.destroy();a.dialog.remove();}
  });
  expect(result).toEqual({rejected:true,unchanged:true,modal:true});
});

test('destroy restores caller-owned attributes with their original values',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {mountDialog}=await import('/dist/index.js');
    const a=window.create();a.binding.destroy();
    a.dialog.setAttribute('aria-modal','false');
    a.dialog.setAttribute('data-state','caller-state');
    a.panel.setAttribute('aria-busy','true');
    a.panel.setAttribute('tabindex','0');
    const binding=mountDialog(a.dialog);
    await binding.controller.open();
    binding.destroy();binding.destroy();
    const result={modal:a.dialog.getAttribute('aria-modal'),state:a.dialog.getAttribute('data-state'),
      busy:a.panel.getAttribute('aria-busy'),tabindex:a.panel.getAttribute('tabindex'),open:a.dialog.open};
    a.dialog.remove();return result;
  });
  expect(result).toEqual({modal:'false',state:'caller-state',busy:'true',tabindex:'0',open:false});
});

test('lockScroll updates release only the owning layer and restore original inline values',async({page})=>{
  const result=await page.evaluate(async()=>{
    document.body.style.setProperty('overflow-y','scroll','important');
    const a=window.create(),b=window.create({lockScroll:false});
    const locks=[];
    const state=()=>locks.push(document.body.style.getPropertyValue('overflow-y'));
    try{
      await a.controller.open();await b.controller.open();state();
      a.binding.update({lockScroll:false});state();
      b.binding.update({lockScroll:true});state();
      a.binding.update({lockScroll:true});state();
      b.binding.update({lockScroll:false});state();
      a.binding.destroy();state();
      b.binding.destroy();state();
      return {locks,priority:document.body.style.getPropertyPriority('overflow-y')};
    }finally{b.binding.destroy();a.binding.destroy();b.dialog.remove();a.dialog.remove();}
  });
  expect(result).toEqual({locks:['hidden','scroll','hidden','hidden','hidden','scroll','scroll'],priority:'important'});
});

for(const mode of ['invalid selector','disabled','hidden','outside']){
  test('initial focus safely falls back to the panel for '+mode,async({page})=>{
    await page.evaluate(async mode=>{
      let a;
      const initialFocus=mode==='invalid selector'?'[':()=>mode==='outside'?document.getElementById('opener'):a.input;
      a=window.create({initialFocus});window.a=a;
      if(mode==='disabled')a.input.disabled=true;
      if(mode==='hidden')a.input.hidden=true;
      await a.controller.open();
    },mode);
    const dialog=page.locator('#dialog-1');
    await expect(dialog).toHaveAttribute('data-state','open');
    await expect(dialog.locator('section')).toBeFocused();
    await page.evaluate(()=>window.a.binding.destroy());
  });
}

test('disabled and aria-disabled close controls cannot dismiss the active modal',async({page})=>{
  await page.evaluate(async()=>{
    window.guardReasons=[];
    window.a=window.create({beforeClose:({reason})=>{window.guardReasons.push(reason);return true;}});
    window.a.close.disabled=true;await window.a.controller.open();
  });
  const dialog=page.locator('#dialog-1'), close=dialog.getByRole('button',{name:'Close',exact:true});
  await expect(dialog).toHaveAttribute('data-state','open');
  const box=await close.boundingBox();expect(box).not.toBeNull();
  await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  expect(await page.evaluate(()=>window.guardReasons)).toEqual([]);
  await expect(page.locator('#dialog-1:modal')).toHaveCount(1);
  await page.evaluate(()=>{window.a.close.disabled=false;window.a.close.setAttribute('aria-disabled','true');});
  await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  expect(await page.evaluate(()=>window.guardReasons)).toEqual([]);
  await expect(page.locator('#dialog-1:modal')).toHaveCount(1);
  await page.evaluate(()=>window.a.close.removeAttribute('aria-disabled'));
  await close.click();
  await expect(dialog).not.toHaveAttribute('open','');
  expect(await page.evaluate(()=>window.guardReasons)).toEqual(['button']);
});

test('pointercancel invalidates a pending backdrop gesture',async({page})=>{
  await page.evaluate(async()=>{
    window.guardReasons=[];
    window.a=window.create({beforeClose:({reason})=>{window.guardReasons.push(reason);return true;}});
    await window.a.controller.open();
    for(const type of ['pointerdown','pointercancel','pointerup']){
      window.a.dialog.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,isPrimary:true,pointerType:'touch',pointerId:41,button:0}));
    }
  });
  await expect(page.locator('#dialog-1:modal')).toHaveCount(1);
  expect(await page.evaluate(()=>window.guardReasons)).toEqual([]);
  await page.mouse.click(2,2);
  await expect(page.locator('#dialog-1')).not.toHaveAttribute('open','');
  expect(await page.evaluate(()=>window.guardReasons)).toEqual(['backdrop']);
});

test('composing Escape and an already handled Escape do not request dismissal',async({page})=>{
  await page.evaluate(async()=>{
    window.guardReasons=[];
    const a=window.create({beforeClose:({reason})=>{window.guardReasons.push(reason);return true;}});
    window.a=a;await a.controller.open();
    a.input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',isComposing:true,bubbles:true,cancelable:true}));
    a.input.addEventListener('keydown',event=>event.preventDefault(),{once:true});
    a.input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  });
  await expect(page.locator('#dialog-1:modal')).toHaveCount(1);
  expect(await page.evaluate(()=>window.guardReasons)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(page.locator('#dialog-1')).not.toHaveAttribute('open','');
  expect(await page.evaluate(()=>window.guardReasons)).toEqual(['escape']);
});

test('host accessible name, description and close label follow option updates and removal',async({page})=>{
  await page.evaluate(()=>{
    window.host=window.mountModalHost(document.body);
    window.handle=window.host.service.open({title:'Original',description:'Original description',closeLabel:'Dismiss original'});
  });
  const dialog=page.locator('dialog');
  await expect(dialog).toHaveAccessibleName('Original');
  await expect(dialog).toHaveAccessibleDescription('Original description');
  await expect(dialog.getByRole('button',{name:'Dismiss original'})).toBeVisible();
  await page.evaluate(()=>window.handle.update({title:'Updated',description:'Updated description',closeLabel:'Dismiss updated'}));
  await expect(dialog).toHaveAccessibleName('Updated');
  await expect(dialog).toHaveAccessibleDescription('Updated description');
  await expect(dialog.getByRole('button',{name:'Dismiss updated'})).toBeVisible();
  await page.evaluate(()=>window.handle.update({description:undefined,closeLabel:undefined}));
  await expect(dialog).not.toHaveAttribute('aria-describedby',/.+/);
  await expect(dialog).toHaveAccessibleDescription('');
  await expect(dialog.getByRole('button',{name:'Close dialog'})).toBeVisible();
  await dialog.getByRole('button',{name:'Close dialog'}).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(()=>window.handle.closed)).toEqual({reason:'button',value:undefined});
});

for(const side of ['left','right','top','bottom']){
  test('drawer '+side+' has the requested geometry and clamps oversized panels to the viewport',async({page})=>{
    await page.setViewportSize({width:390,height:640});
    await page.evaluate(side=>{
      window.host=window.mountModalHost(document.body);
      window.handle=window.host.service.open({title:'Drawer '+side,side,size:'180px'});
    },side);
    const dialog=page.locator('dialog'),panel=dialog.locator('.palm-ui-dialog__panel');
    await expect(dialog).toHaveAttribute('data-state','open');
    await expect(page.locator('dialog:modal')).toHaveCount(1);
    const vertical=side==='top'||side==='bottom';
    const expected=vertical?{x:0,y:side==='top'?0:460,width:390,height:180}:{x:side==='left'?0:210,y:0,width:180,height:640};
    const near=(actual,expected)=>Math.abs(actual-expected)<=1;
    const small=await panel.boundingBox();
    expect(small).not.toBeNull();
    for(const key of ['x','y','width','height'])expect(near(small[key],expected[key]),key).toBe(true);
    await page.evaluate(()=>window.handle.update({size:'1000px'}));
    await expect.poll(async()=>{
      const box=await panel.boundingBox();
      return box&&near(box.x,0)&&near(box.y,0)&&near(box.width,390)&&near(box.height,640);
    }).toBeTruthy();
    await page.evaluate(()=>window.host.destroy());
    await expect(dialog).toHaveCount(0);
  });
}

test('binding update cannot replace the logical policy or observers of a supplied controller',async({page})=>{
  await page.evaluate(async()=>{
    const {createModalController}=await import('/dist/index.js');
    window.ownerEvents=[];window.guardReasons=[];window.foreignCalls=[];
    const controller=createModalController({
      persistent:true,
      beforeClose:({reason})=>{window.guardReasons.push(reason);return true;},
      onEvent:event=>window.ownerEvents.push(event),
    });
    window.a=window.create({controller});
    window.a.binding.update({
      persistent:false,
      beforeClose:()=>{window.foreignCalls.push('guard');return false;},
      onEvent:()=>window.foreignCalls.push('event'),
    });
    await controller.open();
  });
  const dialog=page.locator('#dialog-1');
  await expect(dialog).toHaveAttribute('data-state','open');
  await page.keyboard.press('Escape');
  await expect.poll(()=>page.evaluate(()=>window.ownerEvents)).toContainEqual({type:'close-prevented',reason:'escape'});
  await expect(page.locator('#dialog-1:modal')).toHaveCount(1);
  expect(await page.evaluate(()=>window.guardReasons)).toEqual([]);
  expect(await page.evaluate(()=>window.a.controller.close())).toBe(true);
  await expect(dialog).not.toHaveAttribute('open','');
  expect(await page.evaluate(()=>window.guardReasons)).toEqual(['programmatic']);
  expect(await page.evaluate(()=>window.foreignCalls)).toEqual([]);
  expect(await page.evaluate(()=>window.ownerEvents)).toEqual([
    {type:'open'},{type:'after-open'},{type:'close-prevented',reason:'escape'},
    {type:'close',reason:'programmatic'},{type:'after-close',reason:'programmatic'},
  ]);
  await page.evaluate(()=>{window.a.binding.destroy();window.a.controller.destroy();});
});

test('destroy detaches a supplied controller without destroying it and permits a new native binding',async({page})=>{
  await page.evaluate(async()=>{
    const {createModalController}=await import('/dist/index.js');
    const controller=createModalController();
    window.a=window.create({controller});
    await controller.open();
  });
  await expect(page.locator('#dialog-1:modal')).toHaveCount(1);
  await page.evaluate(()=>{
    window.a.binding.destroy();
    window.b=window.create({controller:window.a.controller});
  });
  await expect(page.locator('#dialog-1')).not.toHaveAttribute('open','');
  expect(await page.evaluate(()=>window.b.controller.getSnapshot())).toEqual({open:false,phase:'closed',pending:false});
  expect(await page.evaluate(()=>window.b.controller.open())).toBe(true);
  await expect(page.locator('#dialog-2:modal')).toHaveCount(1);
  await page.evaluate(()=>window.a.binding.destroy());
  await expect(page.locator('#dialog-2:modal')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('#dialog-2')).not.toHaveAttribute('open','');
  expect(await page.evaluate(()=>window.b.controller.getSnapshot())).toEqual({open:false,phase:'closed',pending:false});
  await page.evaluate(()=>{window.b.binding.destroy();window.b.controller.destroy();});
});

test('a disconnected initially open dialog presents after connection and refresh',async({page})=>{
  const before=await page.evaluate(()=>{
    const parent=document.createElement('div');
    window.a=window.create({initialOpen:true},parent);
    window.detachedParent=parent;
    return {snapshot:window.a.controller.getSnapshot(),nativeOpen:window.a.dialog.open,events:window.a.events};
  });
  expect(before).toEqual({snapshot:{open:true,phase:'closed',pending:false},nativeOpen:false,events:[]});
  await page.evaluate(()=>document.body.append(window.detachedParent));
  await expect(page.locator('#dialog-1')).not.toHaveAttribute('open','');
  await page.evaluate(()=>window.a.controller.refresh());
  await expect(page.locator('#dialog-1:modal')).toHaveCount(1);
  await expect(page.locator('#dialog-1')).toHaveAttribute('data-state','open');
  expect(await page.evaluate(()=>window.a.events)).toEqual([{type:'open'},{type:'after-open'}]);
  await page.evaluate(()=>window.a.binding.destroy());
});

test('host geometry and compact presentation update without obsolete inline overrides',async({page})=>{
  await page.evaluate(()=>{
    window.host=window.mountModalHost(document.body);
    window.handle=window.host.service.open({title:'Layout',content:'Layout content'});
  });
  const dialog=page.locator('dialog'),panel=dialog.locator('.palm-ui-dialog__panel'),title=dialog.getByRole('heading',{name:'Layout'});
  await expect(dialog).toHaveAttribute('data-state','open');
  await expect(dialog).toHaveAccessibleName('Layout');
  const normal=await panel.boundingBox();expect(normal).not.toBeNull();
  const normalTitle=await title.boundingBox();expect(normalTitle).not.toBeNull();
  await page.evaluate(()=>window.handle.update({width:'240px',compact:true}));
  await expect.poll(async()=>Math.abs((await panel.boundingBox()).width-240)).toBeLessThanOrEqual(1);
  await expect(dialog).toHaveAccessibleName('Layout');
  await expect.poll(async()=>{const box=await title.boundingBox();return box&&box.width<=1.5&&box.height<=1.5;}).toBeTruthy();
  await page.evaluate(()=>window.handle.update({side:'right',size:'180px',compact:false}));
  await expect.poll(async()=>{const box=await panel.boundingBox();return box&&Math.abs(box.width-180)<=1&&Math.abs(box.x-720)<=1&&Math.abs(box.height-700)<=1;}).toBeTruthy();
  expect(await panel.evaluate(node=>node.style.maxInlineSize)).toBe('');
  await expect(title).toBeVisible();
  await page.evaluate(()=>window.handle.update({side:undefined,size:undefined,width:undefined}));
  await expect.poll(async()=>Math.abs((await panel.boundingBox()).width-normal.width)).toBeLessThanOrEqual(1);
  expect(await panel.evaluate(node=>[node.style.maxInlineSize,node.style.getPropertyValue('--palm-drawer-size')])).toEqual(['','']);
  await expect(dialog).not.toHaveAttribute('data-side',/.+/);
  await expect.poll(async()=>Math.abs((await title.boundingBox()).width-normalTitle.width)).toBeLessThanOrEqual(1);
  await expect(dialog).toHaveAccessibleName('Layout');
  await page.evaluate(()=>window.host.destroy());
  await expect(dialog).toHaveCount(0);
});

for(const variant of ['owned','supplied controller','supplied binding','supplied binding update']){
  test('returnFocus false suppresses opener restoration for '+variant,async({page})=>{
    const opener=page.locator('#opener');
    await opener.focus();
    await expect(opener).toBeFocused();
    await page.evaluate(async variant=>{
      const {createModalController}=await import('/dist/index.js');
      if(variant==='owned'){
        window.a=window.create({returnFocus:false});
      }else{
        const controller=createModalController(variant==='supplied controller'?{returnFocus:false}:{});
        window.a=window.create(variant==='supplied binding'?{controller,returnFocus:false}:{controller});
      }
      await window.a.controller.open();
      if(variant==='supplied binding update')window.a.binding.update({returnFocus:false});
    },variant);
    const dialog=page.locator('#dialog-1');
    await expect(dialog.getByRole('textbox',{name:'Name'})).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).not.toHaveAttribute('open','');
    await expect(opener).not.toBeFocused();
    await page.evaluate(()=>{window.a.binding.destroy();window.a.controller.destroy();});
  });
}

test('removing the supplied binding returnFocus override restores default opener focus',async({page})=>{
  const opener=page.locator('#opener');
  await opener.focus();
  await page.evaluate(async()=>{
    const {createModalController}=await import('/dist/index.js');
    window.a=window.create({controller:createModalController(),returnFocus:false});
    await window.a.controller.open();
    window.a.binding.update({});
  });
  await expect(page.locator('#dialog-1 input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#dialog-1')).not.toHaveAttribute('open','');
  await expect(opener).toBeFocused();
  await page.evaluate(()=>{window.a.binding.destroy();window.a.controller.destroy();});
});

// Colors from the accepted Tokens source revision 865787d: dialog and drawer
// aliases resolve to color.bg.surface-raised and color.text.primary.
const paletteCases = [
  ['midnight','#252529','#f5f4f5'], ['graphite','#303030','#f0f0f0'],
  ['ember','#262626','#e5e5e5'], ['slate','#2d3842','#f0f4f6'],
  ['carbon','#232323','#fafafa'], ['smoke','#171717','#f4f4f4'],
  ['porcelain','#ffffff','#18181b'], ['paper','#f8fbf9','#20302a'],
];
const cssRgb = hex => 'rgb('+[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)).join(', ')+')';
for(const [theme,bg,fg] of paletteCases){
  test('dialog and drawer inherit scoped theme '+theme+' while live',async({page})=>{
    const initial=theme==='midnight'?'paper':'midnight';
    const [,initialBg,initialFg]=paletteCases.find(([name])=>name===initial);
    await page.evaluate(initial=>{
      const scope=document.createElement('section');
      scope.dataset.palmTheme=initial;
      document.body.append(scope);
      window.themeScope=scope;
      window.host=window.mountModalHost(scope);
      window.handle=window.host.service.open({title:'Theme check',content:'Content'});
    },initial);
    const dialog=page.locator('dialog'),panel=dialog.locator('.palm-ui-dialog__panel');
    await expect(dialog).toHaveAttribute('data-state','open');
    await expect(panel).toHaveCSS('background-color',cssRgb(initialBg));
    await expect(panel).toHaveCSS('color',cssRgb(initialFg));
    await page.evaluate(theme=>{window.themeScope.dataset.palmTheme=theme;},theme);
    await expect(panel).toHaveCSS('background-color',cssRgb(bg));
    await expect(panel).toHaveCSS('color',cssRgb(fg));
    await page.evaluate(()=>window.handle.update({side:'right'}));
    await expect(panel).toHaveCSS('background-color',cssRgb(bg));
    await expect(panel).toHaveCSS('color',cssRgb(fg));
    expect(await dialog.evaluate(node=>node.closest('[data-palm-theme]')===window.themeScope)).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-palm-theme','midnight');
    await page.evaluate(()=>window.host.destroy());
    await expect(dialog).toHaveCount(0);
  });
}

for(const side of ['left','right']){
  test('RTL '+side+' drawer retains physical side, keyboard dismissal and focus return',async({page})=>{
    await page.setViewportSize({width:390,height:640});
    const opener=page.locator('#opener');await opener.focus();
    await page.evaluate(side=>{
      document.documentElement.dir='rtl';
      window.host=window.mountModalHost(document.body);
      window.handle=window.host.service.open({title:'RTL drawer',side,size:'180px'});
    },side);
    const dialog=page.locator('dialog'), panel=dialog.locator('.palm-ui-dialog__panel');
    await expect(dialog).toHaveAttribute('data-state','open');
    await expect(panel).toHaveCSS('direction','rtl');
    const box=await panel.boundingBox();expect(box).not.toBeNull();
    expect(Math.abs(box.x-(side==='left'?0:210))).toBeLessThanOrEqual(1);
    expect(Math.abs(box.width-180)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.height-640)).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect(await page.evaluate(()=>window.handle.closed)).toEqual({reason:'escape',value:undefined});
  });
}

test('narrow dialog remains within viewport at CSS zoom and its close action works',async({page})=>{
  await page.setViewportSize({width:320,height:480});
  const opener=page.locator('#opener');await opener.focus();
  await page.evaluate(async()=>{
    document.documentElement.style.zoom='1.25';
    window.a=window.create();
    await window.a.controller.open();
  });
  const dialog=page.locator('#dialog-1'),panel=dialog.locator('section');
  await expect(dialog).toHaveAttribute('data-state','open');
  await expect(dialog.locator('input')).toBeFocused();
  const box=await panel.boundingBox();expect(box).not.toBeNull();
  expect(box.x).toBeGreaterThanOrEqual(-1);
  expect(box.y).toBeGreaterThanOrEqual(-1);
  expect(box.x+box.width).toBeLessThanOrEqual(321);
  expect(box.y+box.height).toBeLessThanOrEqual(481);
  const close=dialog.getByRole('button',{name:'Close',exact:true});
  await expect(close).toBeInViewport();
  await close.click();
  await expect(dialog).not.toHaveAttribute('open','');
  await expect(opener).toBeFocused();
  await page.evaluate(()=>window.a.binding.destroy());
});

test('forced-colors preserves visible close focus and dialog border',async({page,browserName})=>{
  await page.emulateMedia({forcedColors:'active'});
  const active=await page.evaluate(()=>matchMedia('(forced-colors: active)').matches);
  test.skip(browserName==='webkit'&&!active,'This WebKit build cannot emulate forced-colors; no acceptance credit.');
  expect(active).toBe(true);
  await page.locator('#opener').focus();
  // The generic fixture intentionally uses an unstyled data-modal-close
  // button. Exercise the documented styled close-control contract here.
  await page.evaluate(async()=>{
    window.a=window.create();
    window.a.close.classList.add('palm-ui-dialog__close');
    await window.a.controller.open();
  });
  const dialog=page.locator('#dialog-1'),panel=dialog.locator('section'),close=dialog.getByRole('button',{name:'Close',exact:true});
  await expect(dialog).toHaveAttribute('data-state','open');
  await expect(dialog.locator('input')).toBeFocused();
  await page.keyboard.press('Tab');await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  const colors=await page.evaluate(()=>{
    const probe=document.createElement('span');
    document.body.append(probe);
    try{
      probe.style.color='Highlight';const highlight=getComputedStyle(probe).color;
      probe.style.color='CanvasText';const text=getComputedStyle(probe).color;
      return {highlight,text};
    }finally{probe.remove();}
  });
  await expect(close).toHaveCSS('outline-style','solid');
  await expect(close).toHaveCSS('outline-color',colors.highlight);
  expect(await close.evaluate(node=>parseFloat(getComputedStyle(node).outlineWidth))).toBeGreaterThan(0);
  await expect(panel).toHaveCSS('border-top-color',colors.text);
  expect(await panel.evaluate(node=>parseFloat(getComputedStyle(node).borderTopWidth))).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveAttribute('open','');
  await expect(page.locator('#opener')).toBeFocused();
  await page.evaluate(()=>window.a.binding.destroy());
});

test.describe('emulated touch input',()=>{
  test.use({hasTouch:true,viewport:{width:390,height:640}});
  test('tap close honors veto, retry and teardown',async({page})=>{
    await page.evaluate(async()=>{
      window.allow=false;window.guardReasons=[];
      window.a=window.create({beforeClose:({reason})=>{window.guardReasons.push(reason);return window.allow;}});
      await window.a.controller.open();
    });
    const dialog=page.locator('#dialog-1'),close=dialog.getByRole('button',{name:'Close',exact:true});
    await expect(dialog).toHaveAttribute('data-state','open');
    await close.tap();
    await expect.poll(()=>page.evaluate(()=>window.a.events)).toContainEqual({type:'close-prevented',reason:'button'});
    await expect(page.locator('#dialog-1:modal')).toHaveCount(1);
    await page.evaluate(()=>{window.allow=true;});
    await close.tap();
    await expect(dialog).not.toHaveAttribute('open','');
    expect(await page.evaluate(()=>window.guardReasons)).toEqual(['button','button']);
    await page.evaluate(()=>window.a.binding.destroy());
    expect(await page.evaluate(()=>document.body.style.overflowY)).toBe('');
  });
  test('tap backdrop requests a single backdrop dismissal',async({page})=>{
    await page.evaluate(async()=>{
      window.guardReasons=[];
      window.a=window.create({beforeClose:({reason})=>{window.guardReasons.push(reason);return true;}});
      await window.a.controller.open();
    });
    const dialog=page.locator('#dialog-1');
    await expect(dialog).toHaveAttribute('data-state','open');
    const bounds=await dialog.locator('section').boundingBox();expect(bounds).not.toBeNull();
    expect(bounds.y).toBeGreaterThan(4);
    await page.touchscreen.tap(2,2);
    await expect(dialog).not.toHaveAttribute('open','');
    expect(await page.evaluate(()=>window.guardReasons)).toEqual(['backdrop']);
    await page.evaluate(()=>window.a.binding.destroy());
    expect(await page.evaluate(()=>document.body.style.overflowY)).toBe('');
  });
});

test('native modal escapes a transformed clipping ancestor and dismisses outside that ancestor',async({page})=>{
  await page.setViewportSize({width:900,height:700});
  const opener=page.locator('#opener');
  await opener.focus();
  await page.evaluate(async()=>{
    const wrapper=document.createElement('div');
    wrapper.id='transformed-wrapper';
    Object.assign(wrapper.style,{
      position:'fixed',left:'220px',top:'180px',width:'140px',height:'100px',
      overflow:'hidden',transform:'scale(.75)',
    });
    document.body.append(wrapper);
    window.a=window.create({},wrapper);
    await window.a.controller.open();
  });
  const dialog=page.locator('#dialog-1'),panel=dialog.locator('section');
  await expect(page.locator('#dialog-1:modal')).toHaveCount(1);
  await expect(dialog).toHaveAttribute('data-state','open');
  await expect(dialog.locator('input')).toBeFocused();
  const box=await dialog.boundingBox();expect(box).not.toBeNull();
  for(const [key,value] of Object.entries({x:0,y:0,width:900,height:700})){
    expect(Math.abs(box[key]-value),key).toBeLessThanOrEqual(1);
  }
  const panelBox=await panel.boundingBox();expect(panelBox).not.toBeNull();
  expect(panelBox.width).toBeGreaterThan(140);
  expect(await dialog.evaluate(node=>node.parentElement.id)).toBe('transformed-wrapper');
  expect(await page.evaluate(()=>document.elementFromPoint(2,2)===window.a.dialog)).toBe(true);
  await page.mouse.click(2,2);
  await expect(dialog).not.toHaveAttribute('open','');
  await expect(opener).toBeFocused();
  expect(await page.evaluate(()=>window.a.events.at(-1))).toEqual({type:'after-close',reason:'backdrop'});
  await page.evaluate(()=>window.a.binding.destroy());
  expect(await page.evaluate(()=>document.body.style.overflowY)).toBe('');
});

for(const variant of ['dialog','left','right','top','bottom']){
  test('live resize preserves '+variant+' geometry, focused content and reachable actions',async({page})=>{
    await page.setViewportSize({width:900,height:700});
    const opener=page.locator('#opener');await opener.focus();
    await page.evaluate(variant=>{
      window.host=window.mountModalHost(document.body);
      window.handle=window.host.service.open({
        title:'Resizable window',
        ...(variant==='dialog'?{}:{side:variant,size:'520px'}),
        render(body){
          const field=document.createElement('input');
          field.setAttribute('aria-label','Draft');
          body.append(field);
          for(let index=0;index<30;index++){
            const item=document.createElement('p');item.textContent='Content section '+(index+1);body.append(item);
          }
        },
        renderFooter(footer,context){
          const done=document.createElement('button');done.textContent='Save';
          done.onclick=()=>context.close('saved');footer.append(done);
        },
      });
    },variant);
    const dialog=page.getByRole('dialog',{name:'Resizable window'});
    const panel=dialog.locator('.palm-ui-dialog__panel');
    const field=dialog.getByRole('textbox',{name:'Draft'});
    const close=dialog.getByRole('button',{name:'Close dialog'});
    const save=dialog.getByRole('button',{name:'Save'});
    await expect(dialog).toHaveAttribute('data-state','open');
    await expect(field).toBeFocused();
    await field.fill('Preserve this draft');
    const originalField=await field.elementHandle();
    try{
      for(const viewport of [{width:320,height:480},{width:900,height:700}]){
        await page.setViewportSize(viewport);
        await expect.poll(async()=>{
          const box=await panel.boundingBox();
          if(!box||box.x< -1||box.y< -1||box.x+box.width>viewport.width+1||box.y+box.height>viewport.height+1)return false;
          if(variant==='dialog')return true;
          // Physical edges must stay anchored. Compare literal requested size
          // to the current viewport, not a computed CSS variable.
          const near=(a,b)=>Math.abs(a-b)<=1;
          if(variant==='left'||variant==='right'){
            const width=Math.min(520,viewport.width);
            return near(box.width,width)&&near(box.height,viewport.height)&&near(box.y,0)&&near(box.x,variant==='left'?0:viewport.width-width);
          }
          const height=Math.min(520,viewport.height);
          return near(box.width,viewport.width)&&near(box.height,height)&&near(box.x,0)&&near(box.y,variant==='top'?0:viewport.height-height);
        }).toBe(true);
        await expect(page.locator('dialog:modal')).toHaveCount(1);
        await expect(field).toBeFocused();
        await expect(field).toHaveValue('Preserve this draft');
        expect(await field.evaluate((node,initial)=>node===initial,originalField)).toBe(true);
        await expect(close).toBeInViewport();
        await expect(save).toBeInViewport();
      }
      await page.setViewportSize({width:320,height:480});
      await expect(save).toBeInViewport();
      await save.click();
      expect(await page.evaluate(()=>window.handle.closed)).toEqual({reason:'programmatic',value:'saved'});
      await expect(dialog).toHaveCount(0);
      await expect(opener).toBeFocused();
      expect(await page.evaluate(()=>document.body.style.overflowY)).toBe('');
    }finally{
      await originalField.dispose();
      await page.evaluate(()=>window.host.destroy());
    }
  });
}

test('a detached host container is rejected without acquiring the service',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createModalService,mountModalHost}=await import('/dist/index.js');
    const service=createModalService(),container=document.createElement('div');
    let rejected=false;
    try{const invalid=mountModalHost(container,service);invalid.destroy();}
    catch(error){rejected=error instanceof Error;}
    document.body.append(container);
    const host=mountModalHost(container,service);
    try{
      const handle=service.open({title:'Recovery'});
      const visible=!!container.querySelector('dialog:modal');
      await handle.close(42);
      return {rejected,visible,result:await handle.closed,remaining:container.querySelectorAll('dialog').length};
    }finally{host.destroy();service.dispose();container.remove();}
  });
  expect(result).toEqual({rejected:true,visible:true,result:{reason:'programmatic',value:42},remaining:0});
});

for(const part of ['body','footer']){
  test('initial '+part+' renderer failure settles the broken entry and preserves other windows',async({page})=>{
    const result=await page.evaluate(async part=>{
      const host=window.mountModalHost(document.body);
      const errors=[],cleanups=[];
      const existing=host.service.open({title:'Existing'});
      const failure=new Error('initial '+part+' failure');
      const broken=host.service.open({
        title:'Broken',
        render(container){
          container.append('partial body');
          if(part==='body')throw failure;
          return ()=>cleanups.push('body');
        },
        renderFooter(footer){footer.append('partial footer');if(part==='footer')throw failure;},
        onEvent(event){if(event.type==='error')errors.push(event.error===failure);},
      });
      try{
        const brokenResult=await broken.closed;
        const remaining=[...document.querySelectorAll('dialog:modal')].map(node=>node.getAttribute('aria-label'));
        const locked=document.body.style.overflowY;
        const next=host.service.open({title:'Recovered'});
        await next.close(7);
        const nextResult=await next.closed;
        await existing.close();
        await existing.closed;
        return {brokenResult,remaining,locked,errors,cleanups,nextResult,dialogs:document.querySelectorAll('dialog').length,unlocked:document.body.style.overflowY};
      }finally{host.destroy();}
    },part);
    expect(result).toEqual({
      brokenResult:{reason:'dispose',value:undefined},remaining:['Existing'],locked:'hidden',errors:[true],
      cleanups:part==='footer'?['body']:[],nextResult:{reason:'programmatic',value:7},dialogs:0,unlocked:'',
    });
  });
}

for(const part of ['body render','footer render','body cleanup','footer cleanup']){
  test('failed '+part+' during an update disposes only the broken entry',async({page})=>{
    const result=await page.evaluate(async part=>{
      const host=window.mountModalHost(document.body);
      const existing=host.service.open({title:'Existing'});
      const failure=new Error(part),errors=[],cleanups=[];
      const handle=host.service.open({
        title:'Broken',
        render(container){container.append('old body');return()=>{cleanups.push('body');if(part==='body cleanup')throw failure;};},
        renderFooter(footer){footer.append('old footer');return()=>{cleanups.push('footer');if(part==='footer cleanup')throw failure;};},
        onEvent(event){if(event.type==='error')errors.push(event.error===failure);},
      });
      try{
        if(part.startsWith('body')){
          handle.update({render(container){container.append('new body');if(part==='body render')throw failure;}});
        }else{
          handle.update({renderFooter(footer){footer.append('new footer');if(part==='footer render')throw failure;}});
        }
        const brokenResult=await handle.closed;
        const remaining=[...document.querySelectorAll('dialog:modal')].map(node=>node.getAttribute('aria-label'));
        const locked=document.body.style.overflowY;
        await existing.close(11);
        const existingResult=await existing.closed;
        return {brokenResult,remaining,locked,errors,cleanups:cleanups.sort(),existingResult,dialogs:document.querySelectorAll('dialog').length,unlocked:document.body.style.overflowY};
      }finally{host.destroy();}
    },part);
    expect(result).toEqual({
      brokenResult:{reason:'dispose',value:undefined},remaining:['Existing'],locked:'hidden',errors:[true],
      cleanups:['body','footer'],existingResult:{reason:'programmatic',value:11},dialogs:0,unlocked:'',
    });
  });
}

test('host teardown reports cleanup failure while settling every entry and releasing its service',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createModalService,mountModalHost}=await import('/dist/index.js');
    const service=createModalService(),host=mountModalHost(document.body,service);
    const failure=new Error('cleanup'),cleanups=[];
    const first=service.open({title:'First',render(){return()=>cleanups.push('first');}});
    const second=service.open({title:'Second',render(){return()=>{cleanups.push('second');throw failure;};}});
    let reported=false;
    try{host.destroy();}catch(error){reported=error instanceof AggregateError&&error.errors.includes(failure);}
    const results=await Promise.all([first.closed,second.closed]);
    host.destroy();
    const remaining=document.querySelectorAll('dialog').length,unlocked=document.body.style.overflowY;
    const recovery=mountModalHost(document.body,service);
    try{
      const next=service.open({title:'Recovered'});
      await next.close(7);
      return {reported,cleanups,results,remaining,unlocked,recovered:await next.closed};
    }finally{recovery.destroy();service.dispose();}
  });
  expect(result).toEqual({
    reported:true,cleanups:['second','first'],results:[{reason:'dispose',value:undefined},{reason:'dispose',value:undefined}],
    remaining:0,unlocked:'',recovered:{reason:'programmatic',value:7},
  });
});

test('renderer cancellation honors the button guard and never proposes a value',async({page})=>{
  await page.evaluate(()=>{
    window.host=window.mountModalHost(document.body);
    window.allowed=false;window.reasons=[];window.outcomes=[];
    window.handle=window.host.service.open({
      title:'Cancel renderer',
      beforeClose({reason}){window.reasons.push(reason);return window.allowed;},
      render(container,context){
        const cancel=document.createElement('button');cancel.textContent='Cancel action';
        cancel.onclick=()=>{void context.cancel().then(value=>window.outcomes.push(value));};
        container.append(cancel);
      },
    });
  });
  const dialog=page.getByRole('dialog',{name:'Cancel renderer'}),cancel=dialog.getByRole('button',{name:'Cancel action'});
  await expect(cancel).toBeVisible();
  await cancel.click();
  await expect.poll(()=>page.evaluate(()=>window.outcomes)).toEqual([false]);
  await expect(page.locator('dialog:modal')).toHaveCount(1);
  await page.evaluate(()=>{window.allowed=true;});
  await cancel.click();
  await expect.poll(()=>page.evaluate(()=>window.outcomes)).toEqual([false,true]);
  expect(await page.evaluate(()=>window.handle.closed)).toEqual({reason:'button',value:undefined});
  expect(await page.evaluate(()=>window.reasons)).toEqual(['button','button']);
  await expect(dialog).toHaveCount(0);
  await page.evaluate(()=>window.host.destroy());
});

test('replacing a body renderer with text releases it once and keeps literal content current',async({page})=>{
  await page.evaluate(()=>{
    window.host=window.mountModalHost(document.body);
    window.cleanups=0;
    window.handle=window.host.service.open({
      title:'Replace',render(container){container.append('Rendered body');return()=>{window.cleanups++;};},
    });
  });
  const dialog=page.getByRole('dialog',{name:'Replace'});
  await expect(dialog).toContainText('Rendered body');
  await page.evaluate(()=>window.handle.update({render:undefined,content:'Replacement body'}));
  await expect(dialog).toContainText('Replacement body');
  await expect(dialog).not.toContainText('Rendered body');
  expect(await page.evaluate(()=>window.cleanups)).toBe(1);
  await page.evaluate(()=>window.handle.update({content:'Second text'}));
  await expect(dialog).toContainText('Second text');
  await expect(dialog).not.toContainText('Replacement body');
  await page.evaluate(()=>window.handle.close());
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(()=>window.cleanups)).toBe(1);
  await page.evaluate(()=>window.host.destroy());
});

test('failed mount with a busy supplied controller restores attributes and permits a later mount',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createModalController,mountDialog}=await import('/dist/index.js');
    const controller=createModalController();
    const a=window.create({controller}),b=window.create();
    b.binding.destroy();
    b.dialog.setAttribute('aria-modal','false');
    b.dialog.dataset.state='caller';
    b.panel.setAttribute('aria-busy','false');
    let rejected=false;
    try{const invalid=mountDialog(b.dialog,{controller});invalid.destroy();}
    catch(error){rejected=error instanceof Error;}
    const restored=[b.dialog.getAttribute('aria-modal'),b.dialog.dataset.state,b.panel.getAttribute('aria-busy'),b.panel.getAttribute('tabindex')];
    await controller.open();
    const originalActive=a.dialog.matches(':modal')&&!b.dialog.open;
    a.binding.destroy();
    const replacement=mountDialog(b.dialog,{controller});
    try{
      await controller.open();
      const replacementActive=b.dialog.matches(':modal')&&!a.dialog.open;
      replacement.destroy();
      replacement.update({initialOpen:true,lockScroll:true});
      return {rejected,restored,originalActive,replacementActive,closed:!b.dialog.open,
        unlocked:document.body.style.overflowY,state:b.dialog.dataset.state};
    }finally{replacement.destroy();a.binding.destroy();controller.destroy();a.dialog.remove();b.dialog.remove();}
  });
  expect(result).toEqual({rejected:true,restored:['false','caller','false',null],
    originalActive:true,replacementActive:true,closed:true,unlocked:'',state:'caller'});
});

test('mount requires an active document and does not change caller markup on rejection',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {mountDialog}=await import('/dist/index.js');
    const other=document.implementation.createHTMLDocument('Inactive');
    const dialog=other.createElement('dialog'),panel=other.createElement('section');
    panel.className='palm-ui-dialog__panel';dialog.append(panel);other.body.append(dialog);
    let rejected=false;
    try{const invalid=mountDialog(dialog);invalid.destroy();}
    catch(error){rejected=error instanceof Error;}
    const unchanged=!dialog.hasAttribute('aria-modal')&&!panel.hasAttribute('tabindex');
    document.body.append(document.adoptNode(dialog));
    const binding=mountDialog(dialog);
    try{
      await binding.controller.open();
      return {rejected,unchanged,active:dialog.matches(':modal')};
    }finally{binding.destroy();dialog.remove();}
  });
  expect(result).toEqual({rejected:true,unchanged:true,active:true});
});

test('cancel events request dismissal only from the top layer and preserve guard veto',async({page})=>{
  await page.evaluate(async()=>{
    window.guardReasons=[];window.allowed=false;
    const guard=label=>({reason})=>{window.guardReasons.push([label,reason]);return window.allowed;};
    window.a=window.create({beforeClose:guard('lower')});
    window.b=window.create({beforeClose:guard('upper')});
    await window.a.controller.open();await window.b.controller.open();
  });
  const a=page.locator('#dialog-1'),b=page.locator('#dialog-2');
  await expect(b).toHaveAttribute('data-state','open');
  const prevented=await page.evaluate(()=>{
    const lower=new Event('cancel',{cancelable:true});
    const upper=new Event('cancel',{cancelable:true});
    window.a.dialog.dispatchEvent(lower);window.b.dialog.dispatchEvent(upper);
    return [lower.defaultPrevented,upper.defaultPrevented];
  });
  expect(prevented).toEqual([true,true]);
  await expect.poll(()=>page.evaluate(()=>window.b.events)).toContainEqual({type:'close-prevented',reason:'escape'});
  expect(await page.evaluate(()=>window.guardReasons)).toEqual([['upper','escape']]);
  await expect(page.locator('dialog:modal')).toHaveCount(2);
  await page.evaluate(()=>{window.allowed=true;window.b.dialog.dispatchEvent(new Event('cancel',{cancelable:true}));});
  await expect(b).not.toHaveAttribute('open','');
  await expect(a.locator('input')).toBeFocused();
  expect(await page.evaluate(()=>window.guardReasons)).toEqual([['upper','escape'],['upper','escape']]);
  await page.keyboard.press('Escape');
  await expect(a).not.toHaveAttribute('open','');
  expect(await page.evaluate(()=>window.guardReasons)).toEqual([['upper','escape'],['upper','escape'],['lower','escape']]);
  await page.evaluate(()=>{window.b.binding.destroy();window.a.binding.destroy();});
});

test('autofocus takes priority over the first input and explicit focus follows updated selector',async({page})=>{
  await page.evaluate(async()=>{
    const a=window.create();window.a=a;
    a.end.setAttribute('autofocus','');
    await a.controller.open();
  });
  const dialog=page.locator('#dialog-1');
  await expect(dialog.getByRole('button',{name:'Last'})).toBeFocused();
  await page.evaluate(()=>{
    window.a.binding.update({initialFocus:'input'});
    window.a.controller.focus();
  });
  await expect(dialog.locator('input')).toBeFocused();
  await page.evaluate(()=>window.a.binding.update({initialFocus:()=>{throw new Error('Resolver failed');}}));
  await page.evaluate(()=>window.a.controller.focus());
  await expect(dialog.locator('section')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveAttribute('open','');
  await page.evaluate(()=>window.a.binding.destroy());
});

test('removed nested invoker does not strand focus outside the remaining modal',async({page})=>{
  await page.locator('#opener').focus();
  await page.evaluate(async()=>{
    const a=window.create(),b=window.create({},a.panel);window.a=a;window.b=b;
    await a.controller.open();a.end.focus();await b.controller.open();
    a.end.remove();
    await b.controller.close();
  });
  const parent=page.locator('#dialog-1');
  await expect(parent).toHaveAttribute('data-state','open');
  await expect(page.locator('#dialog-2')).not.toHaveAttribute('open','');
  await expect.poll(()=>parent.evaluate(node=>node.contains(document.activeElement))).toBe(true);
  expect(await page.evaluate(()=>document.body.style.overflowY)).toBe('hidden');
  await page.keyboard.press('Escape');
  await expect(parent).not.toHaveAttribute('open','');
  await expect(page.locator('#opener')).toBeFocused();
  expect(await page.evaluate(()=>document.body.style.overflowY)).toBe('');
  await page.evaluate(()=>{window.b.binding.destroy();window.a.binding.destroy();});
});

test('shadow-local Tab starts from a programmatically focused non-tabbable element',async({page})=>{
  await page.evaluate(async()=>{
    const host=document.createElement('div');document.body.append(host);
    const root=host.attachShadow({mode:'closed'});
    const a=window.create({initialFocus:()=>window.marker},root);
    const marker=document.createElement('span');marker.tabIndex=-1;marker.textContent='Reading position';
    a.end.before(marker);window.marker=marker;
    window.focusCase={host,root,a,marker};
    await a.controller.open();
  });
  const focus=()=>page.evaluate(()=>{
    const {root,a,marker}=window.focusCase;
    return root.activeElement===marker?'marker':root.activeElement===a.input?'input':root.activeElement===a.end?'last':'other';
  });
  expect(await focus()).toBe('marker');
  await page.keyboard.press('Tab');expect(await focus()).toBe('last');
  await page.evaluate(()=>window.focusCase.marker.focus());
  await page.keyboard.press('Shift+Tab');expect(await focus()).toBe('input');
  await page.keyboard.press('Escape');
  await expect.poll(()=>page.evaluate(()=>window.focusCase.a.dialog.open)).toBe(false);
  await page.evaluate(()=>{const {a,host}=window.focusCase;a.binding.destroy();host.remove();});
});

test('shadow-local Tab keeps the panel focused when there are no tabbable controls',async({page})=>{
  await page.evaluate(async()=>{
    const host=document.createElement('div');document.body.append(host);
    const root=host.attachShadow({mode:'closed'});
    const a=window.create({},root);
    for(const control of [a.close,a.input,a.end])control.disabled=true;
    window.emptyCase={host,root,a};
    await a.controller.open();
  });
  const focus=()=>page.evaluate(()=>window.emptyCase.root.activeElement===window.emptyCase.a.panel);
  expect(await focus()).toBe(true);
  await page.keyboard.press('Tab');expect(await focus()).toBe(true);
  await page.keyboard.press('Shift+Tab');expect(await focus()).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(()=>page.evaluate(()=>window.emptyCase.a.dialog.open)).toBe(false);
  await page.evaluate(()=>{const {a,host}=window.emptyCase;a.binding.destroy();host.remove();});
});

test('infinite consumer animation cannot prevent open or close completion',async({page})=>{
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(async()=>{
    const css=document.createElement('style');css.textContent='@keyframes palm-ui-dialog-consumer-loop { from { opacity:1 } to { opacity:.9 } }';
    document.head.append(css);
    const a=window.create();window.a=a;
    a.panel.style.animation='palm-ui-dialog-consumer-loop 1s linear infinite';
    await a.controller.open();
  });
  const dialog=page.locator('#dialog-1');
  await expect(dialog).toHaveAttribute('data-state','open');
  expect(await dialog.locator('section').evaluate(node=>node.getAnimations().some(animation=>animation.effect.getComputedTiming().endTime===Infinity))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveAttribute('open','');
  expect(await page.evaluate(()=>window.a.events)).toEqual([{type:'open'},{type:'after-open'},{type:'close',reason:'escape'},{type:'after-close',reason:'escape'}]);
  expect(await page.evaluate(()=>document.body.style.overflowY)).toBe('');
  await page.evaluate(()=>window.a.binding.destroy());
});

test('host presents existing entries and reentrant renderer additions without duplicate dialogs',async({page})=>{
  await page.evaluate(async()=>{
    const {createModalService,mountModalHost}=await import('/dist/index.js');
    const service=createModalService();window.service=service;
    window.renders=[];window.cleanups=[];
    window.first=service.open({
      title:'Existing first',
      render(container){
        window.renders.push('first');
        const input=document.createElement('input');input.setAttribute('aria-label','Draft');container.append(input);
        window.second=service.open({
          title:'Reentrant second',
          render(body){window.renders.push('second');body.append('Second body');return()=>window.cleanups.push('second');},
        });
        return()=>window.cleanups.push('first');
      },
    });
    window.host=mountModalHost(document.body,service);
  });
  await expect(page.locator('dialog:modal')).toHaveCount(2);
  await expect(page.getByRole('dialog',{name:'Reentrant second'})).toBeVisible();
  expect(await page.evaluate(()=>window.renders)).toEqual(['first','second']);
  expect(await page.evaluate(()=>window.service.getSnapshot().map(entry=>entry.options.title))).toEqual(['Existing first','Reentrant second']);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog:modal')).toHaveCount(1);
  await expect(page.getByRole('dialog',{name:'Existing first'}).locator('input')).toBeFocused();
  expect(await page.evaluate(()=>window.second.closed)).toEqual({reason:'escape',value:undefined});
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog')).toHaveCount(0);
  expect(await page.evaluate(()=>window.first.closed)).toEqual({reason:'escape',value:undefined});
  expect(await page.evaluate(()=>window.cleanups)).toEqual(['second','first']);
  expect(await page.evaluate(()=>document.body.style.overflowY)).toBe('');
  await page.evaluate(()=>{window.host.destroy();window.service.dispose();});
});
