/* Voice to text: matching, learning from choices, training, saving, both tap modes.
   The browser's speech recognizer is replaced with a fake so results are predictable.
   Run after npm ci; CHROMIUM_EXECUTABLE_PATH optionally selects a preinstalled Chromium. */
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),http=require('node:http');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const fakeRecognizer=()=>{
  class FakeRecognition{
    start(){window.fakeRec=this;window.recStarts=(window.recStarts||0)+1;}
    stop(){if(window.fakeRec===this){window.fakeRec=null;this.onend&&this.onend();}}
    abort(){this.stop();}
  }
  window.SpeechRecognition=window.webkitSpeechRecognition=FakeRecognition;
  // Say one utterance: the first entry is the recognizer's best guess, the rest are alternatives.
  window.fakeSay=alternatives=>{
    const rec=window.fakeRec;
    const result=Object.assign(alternatives.map(transcript=>({transcript})),{isFinal:true});
    rec.onresult({resultIndex:0,results:[result]});rec.stop();
  };
};
(async()=>{
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost'),rel=url.pathname.replace(/^\/Speechy\//,'');
    if(!url.pathname.startsWith('/Speechy/')||rel.includes('..')||rel.includes('node_modules')){res.writeHead(404).end();return;}
    try{const file=path.join(root,rel||'index.html');const body=await fs.readFile(file);res.setHeader('Content-Type',({'.js':'application/javascript','.html':'text/html','.webmanifest':'application/manifest+json','.png':'image/png'})[path.extname(file)]||'application/octet-stream');res.setHeader('Cache-Control','no-store');res.end(body);}catch(_){res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE_PATH||undefined,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu'],headless:true});
  try{
    const context=await browser.newContext({viewport:{width:1024,height:768}});
    const errors=[];context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
    await context.route(/https:\/\//,route=>route.abort());
    await context.addInitScript(fakeRecognizer);
    const url=`http://127.0.0.1:${server.address().port}/Speechy/`;
    const ready=page=>page.waitForFunction(()=>document.getElementById('app')?.inert===false);
    const page=await context.newPage();await page.goto(url);await ready(page);
    const mute=()=>page.evaluate(()=>{window.spoken=[];speechSynthesis.speak=u=>spoken.push(u.text);speechSynthesis.cancel=()=>{};});
    await mute();
    const target=await page.evaluate(()=>phrasesFor('quick').find(p=>p.split(' ').length>=2));
    const garbled='blorp zing quab';

    // 1. Unknown speech: no close phrase, but the exact words are offered.
    await page.locator('#voiceBtn').click();
    assert(await page.locator('#voiceDialog').evaluate(d=>d.open));
    assert(await page.locator('#voiceMic').evaluate(el=>el===document.activeElement),'mic button has focus');
    await page.locator('#voiceMic').click();
    assert.equal(await page.locator('#voiceMic').getAttribute('aria-pressed'),'true');
    await page.evaluate(g=>fakeSay([g]),garbled);
    assert.equal(await page.locator('#voiceMic').getAttribute('aria-pressed'),'false');
    assert.equal(await page.locator('#voiceScreen').innerText(),garbled);
    assert.equal(await page.locator('#voiceChoices .tile').last().locator('span').innerText(),garbled);

    // 2. Typing what was meant speaks it and teaches Speechy that sound.
    await page.locator('#voiceFix summary').click();
    await page.locator('#voiceFixInput').fill(target.slice(0,Math.min(12,target.length)));
    await page.locator('#voiceFixResults .tile',{hasText:target}).first().click();
    assert.deepEqual(await page.evaluate(()=>spoken),[target]);
    assert.deepEqual(await page.evaluate(t=>voiceHeard[t],target),[garbled]);

    // 3. The same unclear speech now finds the phrase first.
    await page.locator('#voiceMic').click();await page.evaluate(g=>fakeSay([g]),garbled);
    assert.equal(await page.locator('#voiceChoices .voice-best span').innerText(),target);
    // Alternatives from the recognizer are matched too.
    await page.locator('#voiceMic').click();await page.evaluate(([g,t])=>fakeSay(['something unrelated',t.toUpperCase()]),[garbled,target]);
    assert.equal(await page.locator('#voiceChoices .voice-best span').innerText(),target);
    await mute();
    await page.locator('#voiceChoices .voice-best').click();
    assert.deepEqual(await page.evaluate(()=>spoken),[target]);
    assert.equal(await page.locator('#voiceChoices .tile').count(),0,'choices clear after use');

    // 4. Training tab: find a phrase, record a sample, remove it.
    await page.locator('#voiceTabTrain').click();
    assert(await page.locator('#voiceTalk').isHidden());
    await page.locator('#voiceTaught .tile',{hasText:target}).click();
    assert.equal(await page.locator('#voiceTrainPhrase').innerText(),target);
    await page.locator('#voiceTrainRec').click();
    assert(await page.locator('#voiceMic').isDisabled()===true||await page.locator('#voiceMic').isHidden());
    await page.evaluate(()=>fakeSay(['frob nizzle']));
    // Picking the phrase also taught the recognizer's wrong top guess from step 3.
    assert.deepEqual(await page.evaluate(t=>voiceHeard[t],target),[garbled,'something unrelated','frob nizzle']);
    assert.equal(await page.locator('#voiceTrainList li').count(),3);
    await page.locator('#voiceTrainRec').click();await page.evaluate(t=>fakeSay([t]),target);
    assert.match(await page.locator('#voiceTrainLive').innerText(),/exactly right/);
    assert.equal(await page.evaluate(t=>voiceHeard[t].length,target),3,'a correct hearing is not stored');
    await page.locator('#voiceTrainList button').last().click();
    assert.deepEqual(await page.evaluate(t=>voiceHeard[t],target),[garbled,'something unrelated']);
    // Teach a brand-new phrase.
    await page.locator('#voiceTrainFind').fill('Charge my wheelchair tonight');
    await page.locator('#voiceTrainResults .tile').last().click();
    await page.locator('#voiceTrainRec').click();await page.evaluate(()=>fakeSay(['charred my wheel chef']));
    assert.deepEqual(await page.evaluate(()=>voiceHeard['Charge my wheelchair tonight']),['charred my wheel chef']);

    // 5. Saving: training and the auto-speak setting survive a reload and pass backup validation.
    await page.locator('#voiceTabTalk').click();
    await page.locator('#voiceAuto').check();
    await page.locator('#voiceClose').click();
    assert(await page.locator('#voiceBtn').evaluate(el=>el===document.activeElement),'focus returns to the button');
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('speechy:board:v1')||'{}').data?.settings?.voiceAuto===true);
    await page.reload();await ready(page);await mute();
    assert.deepEqual(await page.evaluate(t=>voiceHeard[t],target),[garbled,'something unrelated']);
    assert.equal(await page.evaluate(()=>settings.voiceAuto),true);

    // 6. Auto-speak: a confident match is said at once; choices stay to correct it.
    await page.locator('#voiceBtn').click();
    await page.locator('#voiceMic').click();await page.evaluate(g=>fakeSay([g]),garbled);
    assert.deepEqual(await page.evaluate(()=>spoken),[target]);
    assert(await page.locator('#voiceChoices .tile').count()>=2);
    assert.match(await page.locator('#voiceHeardLine').innerText(),/Not right\?/);

    // 7. Tap builds: a choice is added to the message instead of spoken.
    await page.locator('#voiceClose').click();
    await page.evaluate(()=>{settings.voiceAuto=false;mode='build';buffer='';renderSaid();});await mute();
    await page.locator('#voiceBtn').click();
    await page.locator('#voiceMic').click();await page.evaluate(g=>fakeSay([g]),garbled);
    await page.locator('#voiceChoices .voice-best').click();
    assert.deepEqual(await page.evaluate(()=>spoken),[]);
    assert(await page.evaluate(t=>buffer.includes(t.replace(/[.?!]$/,'')),target),'phrase added to the message');
    await page.locator('#voiceClose').click();

    // 8. A browser without speech recognition still lets the person type.
    const plain=await browser.newPage();await plain.route(/https:\/\//,route=>route.abort());
    await plain.addInitScript(()=>{delete window.webkitSpeechRecognition;delete window.SpeechRecognition;});
    await plain.goto(url);await ready(plain);await plain.locator('#voiceBtn').click();
    assert(await plain.locator('#voiceMic').isDisabled());
    assert(await plain.locator('#voiceFix').evaluate(d=>d.open));
    assert.match(await plain.locator('#voiceSupport').innerText(),/doesn’t include speech recognition/);

    // 9. Phone width: the panel fits.
    await page.setViewportSize({width:375,height:700});await page.locator('#voiceBtn').click();
    const box=await page.locator('#voiceDialog').boundingBox();
    assert(box.x>=0&&box.x+box.width<=375&&box.height<=700,'fits on a phone');
    await page.screenshot({path:path.join(require('os').tmpdir(),'speechy-voice-phone.png')});
    assert.deepEqual(errors,[]);
    console.log('PASS: unknown speech, learning from a typed fix, learned match, recognizer alternatives, training add/remove/new phrase, saved across reload, auto-speak, Tap builds, unsupported browser, phone fit.');
  }finally{await browser.close();server.close();}
})().catch(error=>{console.error(error);process.exit(1);});
