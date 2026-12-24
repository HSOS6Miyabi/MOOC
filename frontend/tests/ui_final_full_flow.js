async (sourcePage, capture = async () => {}, captureDiagnostic = async () => {}, verifyEncodedBytes) => {
  const result = { origin: '', ids: {}, assertions: [], requests: [], viewports: {}, runtimeErrors: [] };
  const check = (name, passed, details = null) => {
    result.assertions.push({ name, passed: Boolean(passed), details });
    if (!passed) throw new Error(`UI end-to-end check failed: ${name}; ${JSON.stringify({ details, state: result })}`);
  };
  const rawConfig = await sourcePage.evaluate(() => window.name);
  if (!rawConfig) throw new Error('Set window.name to the JSON from .local/ui-final-e2e-session.json before running this test.');
  const config = JSON.parse(rawConfig);
  const origin = config.origin;
  result.origin = origin;
  const browser = sourcePage.context().browser();
  const contexts = {};
  const pages = {};
  const consoleErrors = [];
  const pageErrors = [];
  const expectedRuntimeErrors = [];
  let expectingStudentPermissionDenial = false;
  let expectingStudentUploadConnectionReset = false;
  let expectingAnswerRecovery = false;
  let unavailableRevisionUrl = '';
  const expectedGradeReadFailures = new Map();

  for (const role of ['teacher', 'student', 'admin']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addCookies([{
      name: 'smartcourse_session',
      value: config.users[role].session,
      domain: 'localhost',
      path: '/',
      httpOnly: true,
      secure: false,
      sameSite: 'Lax'
    }]);
    const page = await context.newPage();
    page.on('response', response => {
      const url = response.url();
      if (url.includes('/api/v1/') && response.request().method() !== 'GET') {
        result.requests.push({ role, method: response.request().method(), status: response.status(), path: new URL(url).pathname });
      }
    });
    page.on('console', message => {
      if (message.type() !== 'error') return;
      const text = `${role}: ${message.text()}`;
      if (role === 'student' && expectingStudentPermissionDenial && message.text() === 'Failed to load resource: the server responded with a status of 403 (Forbidden)') {
        expectedRuntimeErrors.push(text);
      } else if (role === 'teacher' && unavailableRevisionUrl && message.location().url === unavailableRevisionUrl && message.text() === 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)') {
        expectedRuntimeErrors.push(text);
      } else if (role === 'teacher' && (expectedGradeReadFailures.get(message.location().url) || 0) > 0 && message.text() === 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)') {
        const url = message.location().url;
        expectedGradeReadFailures.set(url, expectedGradeReadFailures.get(url) - 1);
        expectedRuntimeErrors.push(text);
      } else if (role === 'student' && expectingAnswerRecovery && /\/api\/v1\/attempts\/[^/]+\/answers$/.test(message.location().url) && /ERR_CONNECTION_RESET|status of 409/.test(message.text())) {
        expectedRuntimeErrors.push(text);
      } else if (role === 'student' && expectingStudentUploadConnectionReset && message.text() === 'Failed to load resource: net::ERR_CONNECTION_RESET') {
        expectedRuntimeErrors.push(text);
      } else {
        consoleErrors.push(text);
      }
    });
    page.on('pageerror', error => pageErrors.push(`${role}: ${error.message}`));
    await page.goto(origin);
    await page.waitForFunction(async () => {
      try { return (await (await fetch('/api/v1/me')).json()).user !== undefined; }
      catch { return false; }
    }, null, { timeout: 10000 });
    const identity = await page.evaluate(async () => (await (await fetch('/api/v1/me')).json()).user);
    const expected = role === 'admin' ? 'admin' : role;
    check(`${role} session is authenticated`, identity.platform_role === expected, { username: identity.username, role: identity.platform_role });
    contexts[role] = context;
    pages[role] = page;
  }

  const teacher = pages.teacher;
  const student = pages.student;
  const admin = pages.admin;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const className = `UI Replay Class ${suffix}`;
  const collectionName = `UI Replay Course ${suffix}`;
  const lessonName = `UI Replay Lesson ${suffix}`;
  const resourceName = `UI Replay Resources ${suffix}`;
  const resourceItemName = `UI Replay Resource Note ${suffix}`;
  const pdfTitle = `UI Replay PDF ${suffix}`;
  const videoTitle = `UI Replay Real Video ${suffix}`;
  const resourceComment = `UI replay resource ${suffix}: this note is visible after joining the class.`;
  const homeworkName = `UI Replay Homework ${suffix}`;
  const labName = `UI Replay Lab ${suffix}`;
  const examName = `UI Replay Secure Exam ${suffix}`;
  const studentComment = `UI replay ${suffix}: explicit types clarify intended values.`;
  const teacherReply = `UI replay ${suffix}: compare the same expression with a declared type.`;
  result.fixtureNames = { className, collectionName, lessonName, resourceName, resourceItemName, pdfTitle, homeworkName, labName, examName, teacher: config.users.teacher.username, student: config.users.student.username };

  await capture(teacher, '01-teacher-home');
  await teacher.waitForTimeout(250);
  await teacher.getByRole('button', { name: '创建教学班' }).click();
  await teacher.getByLabel('教学班名称').fill(className);
  await capture(teacher, '02-create-class');
  await teacher.getByLabel('教学班介绍').fill('Synthetic class created by the repeatable browser flow.');
  let classCreates = 0, releaseClassCreate;
  const classCreateGate = new Promise(resolve => { releaseClassCreate = resolve; });
  const classCreateRoute = async route => { if (route.request().method() === 'POST') { classCreates++; await classCreateGate; } await route.continue(); };
  await teacher.route('**/api/v1/classes', classCreateRoute);
  const classResponsePromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/classes');
  try {
    await teacher.getByRole('dialog', { name: '创建教学班' }).locator('form').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
    await teacher.getByRole('button', { name: '正在创建…' }).waitFor({state:'visible'});
    await teacher.keyboard.press('Escape');
    check('class creation prevents cancellation and duplicate submissions while saving', await teacher.getByRole('dialog', { name: '创建教学班' }).isVisible() && await teacher.getByRole('button', { name: '取消', exact: true }).isDisabled());
  } finally { releaseClassCreate(); }
  const classResponse = await classResponsePromise;
  await teacher.getByRole('dialog', { name: '创建教学班' }).waitFor({state:'detached'});
  await teacher.unroute('**/api/v1/classes', classCreateRoute);
  check('class creation sends exactly one POST', classCreates === 1, {classCreates});
  const classPayload = await classResponse.json();
  result.ids.classId = classPayload.id;
  check('teacher creates a class through the UI', classResponse.status() === 201 && Boolean(result.ids.classId), { status: classResponse.status(), classId: result.ids.classId });

  // New content starts with no blocks; create exactly one explicit prose block.
  const courseAuthorTitle=teacher.locator('.course-author-page').getByRole('textbox',{name:'标题',exact:true});
  // Markdown failure diagnostics: only structural metadata, never source text or URLs.
  let markdownAddSequence=0;
  const addCourseMarkdown=async()=>{
    const sequence=++markdownAddSequence;
    const snapshot=async()=>{
      let timer;
      try{return await Promise.race([teacher.evaluate(()=>{
      const rect=node=>{
        if(!node)return null;
        const r=node.getBoundingClientRect(),style=getComputedStyle(node);
        return {x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height),
          display:style.display,visibility:style.visibility,
          inViewport:r.width>0&&r.height>0&&r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth};
      };
      const visible=node=>{
        const box=rect(node);
        return !!box&&box.width>0&&box.height>0&&box.display!=='none'&&box.visibility==='visible'&&!node.closest('[hidden]');
      };
      const cards=[...document.querySelectorAll('.course-block-card[data-block-kind="markdown"]')];
      return {
        viewport:{width:innerWidth,height:innerHeight},scrollY:Math.round(scrollY),
        blocks:document.querySelectorAll('.course-block-card').length,markdownBlocks:cards.length,
        cards:cards.slice(0,8).map(card=>{
          const body=card.querySelector('.course-block-body'),toggle=card.querySelector('.course-block-toggle');
          const fallback=[...card.querySelectorAll('p[role="status"]')].find(node=>node.textContent?.trim()==='正在载入正文编辑器…');
          const editables=[...card.querySelectorAll('[aria-label="editable markdown"]')];
          return {expanded:toggle?.getAttribute('aria-expanded')??null,bodyHidden:body?.hidden??null,
            bodyInert:!!body?.closest('[inert]')||!!body?.querySelector('[inert]'),card:rect(card),body:rect(body),
            fallbackPresent:!!fallback,fallbackVisible:visible(fallback),editableCount:editables.length,
            editables:editables.slice(0,4).map(node=>({expectedAria:node.getAttribute('aria-label')==='editable markdown',
              contentEditable:node.isContentEditable,hidden:!!node.closest('[hidden]'),inert:!!node.closest('[inert]'),
              visible:visible(node),geometry:rect(node)}))};
        })
      };
      }),new Promise(resolve=>{timer=setTimeout(()=>resolve({unavailable:true}),1500);})]);
      }catch{return {unavailable:true};}finally{clearTimeout(timer);}
    };
    const failures=[],maxFailures=20;
    const remember=entry=>{if(failures.length<maxFailures)failures.push(entry);};
    const resource=request=>{
      try{
        const url=new URL(request.url()),base=new URL(teacher.url());
        const kind=request.resourceType();
        return url.origin===base.origin&&['script','stylesheet'].includes(kind)?kind:null;
      }catch{return null;}
    };
    const onResponse=response=>{const kind=resource(response.request());if(kind&&response.status()>=400)remember({kind,status:response.status()});};
    const onRequestFailed=request=>{const kind=resource(request);if(kind)remember({kind,failure:'transport'});};
    const safeErrorType=error=>['Error','TypeError','SyntaxError','ReferenceError','RangeError','TimeoutError','AbortError'].includes(error?.name)?error.name:'OtherError';
    const onPageError=error=>remember({kind:'page-error',type:safeErrorType(error)});
    teacher.on('response',onResponse);
    teacher.on('requestfailed',onRequestFailed);
    teacher.on('pageerror',onPageError);
    let before,afterClick,phase='click';
    try{
      before=await snapshot();
      await teacher.getByRole('button',{name:'添加正文',exact:true}).click();
      afterClick=await snapshot();
      const block=teacher.locator('.course-block-card[data-block-kind="markdown"]');
      const editor=block.locator('[aria-label="editable markdown"]');
      phase='visible-wait';
      await editor.waitFor({state:'visible'});
      return editor;
    }catch(original){
      const afterFailure=await snapshot();
      console.error('[course-markdown-diagnostic] '+JSON.stringify({sequence,phase,errorType:safeErrorType(original),
        before,afterClick,afterFailure,sameOriginResourceFailures:failures}));
      try{await capture(teacher,'markdown-failure-'+sequence,{structuralOnly:true});}catch{/* keep original failure */}
      throw original;
    }finally{
      teacher.off('response',onResponse);
      teacher.off('requestfailed',onRequestFailed);
      teacher.off('pageerror',onPageError);
    }
  };
  // End Markdown failure diagnostics.
  await teacher.getByRole('button', { name: '共享内容库' }).click();
  await teacher.getByRole('button', { name: '创建集合' }).click();
  await teacher.getByLabel('名称').fill(collectionName);
  await teacher.getByLabel('介绍').fill('Synthetic course collection created by the UI test.');
  await capture(teacher, '03-create-collection');
  const collectionResponsePromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/collections');
  await teacher.getByRole('button', { name: '创建集合', exact: true }).last().click();
  const collectionResponse = await collectionResponsePromise;
  const collectionPayload = await collectionResponse.json();
  result.ids.collectionId = collectionPayload.id;
  await teacher.getByRole('button', { name: new RegExp(collectionName) }).click();
  await teacher.getByRole('button', { name: '添加内容' }).click();
  const newLessonMarkdown=await addCourseMarkdown();
  await courseAuthorTitle.fill(lessonName);
  await newLessonMarkdown.fill('This synthetic lesson explains why explicit types help reviewers understand a program.');
  await capture(teacher, '04-markdown-rich');
  const markdownSource = '# Synthetic lesson\n\nThis synthetic lesson explains why explicit types help reviewers understand a program.\n\n- Markdown source mode marker';
  await teacher.getByRole('radio', { name: 'Source mode', exact: true }).click();
  const sourceEditor = teacher.locator('.mdxeditor-source-editor .cm-content');
  await sourceEditor.waitFor({ state: 'visible' });
  await sourceEditor.fill(markdownSource);
  await capture(teacher, '05-markdown-source');
  check('Markdown editor switches to source mode and accepts Markdown source',
    (await sourceEditor.innerText()).includes('Markdown source mode marker'),
    { sourceVisible: await sourceEditor.isVisible() });
  await teacher.getByRole('radio', { name: 'Rich text', exact: true }).click();
  await teacher.locator('[aria-label="editable markdown"]').waitFor({ state: 'visible' });
  const richTextAfterSource = await teacher.locator('[aria-label="editable markdown"]').innerText();
  check('Markdown editor returns to rich-text mode with source changes preserved',
    richTextAfterSource.includes('Markdown source mode marker') && richTextAfterSource.includes('Synthetic lesson'),
    { richTextAfterSource });
  // Structural diagnostics for this synthetic fixture: do not log rendered text, URLs or asset identifiers.
  async function markdownDropStructure(stage){
    let timer;
    try{
      const info=await Promise.race([teacher.evaluate(marker=>{
        const editors=[...document.querySelectorAll('[aria-label="editable markdown"]')];
        return {editorCount:editors.length,editors:editors.slice(0,4).map(editor=>{
          const textNodes=[],walker=document.createTreeWalker(editor,NodeFilter.SHOW_TEXT);
          for(let node;node=walker.nextNode();)if(node.textContent.includes(marker))textNodes.push(node);
          const items=[...editor.querySelectorAll('li')].filter(item=>item.textContent.includes(marker));
          const images=[...editor.querySelectorAll('img')];
          return {
            markerContained:editor.textContent.includes(marker),
            matchingTextNodes:textNodes.length,exactTextNodes:textNodes.filter(n=>n.textContent.trim()===marker).length,
            textParents:textNodes.slice(0,8).map(node=>({parent:node.parentElement?.tagName??null,exact:node.textContent.trim()===marker})),
            matchingListItems:items.length,matchingListShapes:items.slice(0,4).map(item=>({
              exact:item.textContent.trim()===marker,children:[...item.children].slice(0,8).map(child=>({tag:child.tagName,containsMarker:child.textContent.includes(marker),exact:child.textContent.trim()===marker})),
              imageOrder:images.slice(0,8).map(image=>item.contains(image)?'inside':item.compareDocumentPosition(image)&Node.DOCUMENT_POSITION_FOLLOWING?'after':'before')
            })),
            imageCount:images.length
          };
        })};
      },'Markdown source mode marker'),new Promise(resolve=>{timer=setTimeout(()=>resolve({unavailable:true}),1500);})]);
      console.log('[markdown-drop-structure] '+JSON.stringify({stage,...info}));
    }catch{console.log('[markdown-drop-structure] '+JSON.stringify({stage,unavailable:true}));}
    finally{clearTimeout(timer);}
  }
  await markdownDropStructure('rich-from-source');
  const richEditor = teacher.locator('[aria-label="editable markdown"]');
  const undoRedoMarker = `Undo redo marker ${suffix}`;
  await richEditor.click();
  await richEditor.press('Control+End');
  await richEditor.press('Enter');
  await richEditor.type(undoRedoMarker);
  await teacher.waitForFunction(marker => document.querySelector('[aria-label="editable markdown"]')?.textContent?.includes(marker), undoRedoMarker);
  await richEditor.press('Control+z');
  await teacher.waitForFunction(marker => !document.querySelector('[aria-label="editable markdown"]')?.textContent?.includes(marker), undoRedoMarker);
  await richEditor.press('Control+Shift+z');
  await teacher.waitForFunction(marker => document.querySelector('[aria-label="editable markdown"]')?.textContent?.includes(marker), undoRedoMarker);
  check('Markdown editor undo and redo restore the same rich-text edit',
    (await richEditor.innerText()).includes(undoRedoMarker));
  await richEditor.press('Control+z');
  await teacher.waitForFunction(marker => !document.querySelector('[aria-label="editable markdown"]')?.textContent?.includes(marker), undoRedoMarker);
  await markdownDropStructure('after-undo-redo');
  const markdownEditor = teacher.locator('.markdown-editor').last();
  check('Markdown editor exposes lossless AVIF encoding for screenshot-style illustrations',
    await markdownEditor.getByRole('checkbox', { name: '插图优先无损 AVIF' }).count() === 1);

  const markdownImageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP4z8DwHwgbGMA0EAEAPdkHevpJ8dsAAAAASUVORK5CYII=';
  const markdownDropMarkerText = 'Markdown source mode marker';
  // The rich editor can normalize neighboring text into this list item after undo/redo.
  // Locate the original list item, then verify the marker's exact caret inside it.
  const dropMarker = richEditor.locator('li').filter({ hasText: markdownDropMarkerText });
  const dispatchMarkdownImage = async (kind, name) => {
    const target = kind === 'paste' ? richEditor : dropMarker;
    if (kind === 'drop') await target.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }));
    const [response] = await Promise.all([
      teacher.waitForResponse(response =>
        response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/assets'),
      target.evaluate((element, payload) => {
        const raw = atob(payload.base64);
        const bytes = Uint8Array.from(raw, character => character.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(new File([bytes], payload.name, { type: 'image/png' }));
        const options = { bubbles: true, cancelable: true };
        if (payload.kind === 'paste') {
          element.dispatchEvent(new ClipboardEvent('paste', { ...options, clipboardData: transfer }));
          return;
        }
        // Use the last visual line, not the full text's union rectangle: the marker can wrap.
        const editable = element.closest('[contenteditable="true"]');
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let markerNode, markerEnd, node;
        while ((node = walker.nextNode())) {
          const start = node.data.indexOf(payload.marker);
          if (start < 0) continue;
          if (markerNode || node.data.indexOf(payload.marker, start + payload.marker.length) >= 0)
            throw new Error('Markdown drop marker must be unique within its list item');
          markerNode = node;
          markerEnd = start + payload.marker.length;
        }
        if (!editable || !markerNode) throw new Error('Markdown drop marker has no editable text');
        const end = document.createRange();
        end.setStart(markerNode, markerEnd);
        end.collapse(true);
        const lastGlyph = document.createRange();
        lastGlyph.setStart(markerNode, markerEnd - 1);
        lastGlyph.setEnd(markerNode, markerEnd);
        const boxes = [...end.getClientRects(), ...lastGlyph.getClientRects()].filter(rect => rect.height > 0);
        for (const bounds of boxes) {
          const baseX = Math.round(bounds.right);
          const baseY = Math.round(bounds.top + bounds.height / 2);
          for (const dy of [0, -2, 2]) for (const dx of [0, -1, 1, -2, 2, -3, 3, -4, 4]) {
            const x = baseX + dx, y = baseY + dy;
            const hit = document.elementFromPoint(x, y);
            const caret = document.caretRangeFromPoint?.(x, y);
            const position = caret ? null : document.caretPositionFromPoint?.(x, y);
            // The browser may hit the list item beside the inline span. It must still
            // resolve to the exact marker end inside this editable, not the next block.
            if (!hit || !element.contains(hit) || !editable.contains(hit) ||
                (caret?.startContainer ?? position?.offsetNode) !== markerNode ||
                (caret?.startOffset ?? position?.offset) !== markerEnd) continue;
            for (const type of ['dragover', 'drop']) {
              hit.dispatchEvent(new DragEvent(type, { ...options, dataTransfer: transfer, clientX: x, clientY: y }));
            }
            return;
          }
        }
        throw new Error('Markdown drop did not hit the visible marker end caret');
      }, { kind, name, base64: markdownImageBase64, marker: markdownDropMarkerText })
    ]);
    if (!response.ok()) {
      throw new Error('Markdown ' + kind + ' image upload returned HTTP ' + response.status() + ': ' + (await response.text()).slice(0, 300));
    }
    return { response, payload: await response.json() };
  };
  const pasteSentence = 'This synthetic lesson explains why explicit types help reviewers understand a program.';
  const pasteParagraph = richEditor.getByText(pasteSentence, { exact: true });
  await pasteParagraph.click();
  await pasteParagraph.evaluate(paragraph => {
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
    let node, tail;
    while ((node = walker.nextNode())) if (node.textContent.length) tail = node;
    if (!tail) throw new Error('Markdown paste paragraph has no text');
    const caret = document.createRange(), selection = getSelection();
    caret.setStart(tail, tail.textContent.length);
    caret.collapse(true);
    selection.removeAllRanges();
    selection.addRange(caret);
  });
  await teacher.waitForFunction(sentence => {
    const selection = getSelection(), anchor = selection?.anchorNode;
    return selection?.isCollapsed && anchor?.textContent === sentence && selection.anchorOffset === sentence.length;
  }, pasteSentence);
  const pastedMarkdownImage = await dispatchMarkdownImage('paste', 'markdown-paste.png');
  // XHR completion precedes the insertion transaction and dialog/focus cleanup.
  await teacher.waitForFunction(url => [...document.querySelectorAll('.mdxeditor-rich-text-editor img')]
    .some(image => new URL(image.src,location.href).pathname===url),pastedMarkdownImage.payload.url);
  await teacher.getByRole('dialog',{name:'插入图片'}).waitFor({state:'hidden'});
  await markdownDropStructure('after-paste-before-drop');
  let droppedMarkdownImage;
  try {
    droppedMarkdownImage = await dispatchMarkdownImage('drop', 'markdown-drop.png');
  } catch (original) {
    await markdownDropStructure('drop-failure');
    try { await captureDiagnostic(teacher, 'markdown-drop-failure'); } catch { /* preserve the original failure */ }
    throw original;
  }
  await markdownEditor.locator('img').nth(1).waitFor({ state: 'visible', timeout: 10000 });
  const insertedImageOrder = await richEditor.locator('img').evaluateAll((images, urls) => {
    const paths = images.map(image => new URL(image.src, location.href).pathname);
    return urls.map(url => paths.indexOf(new URL(url, location.href).pathname));
  }, [pastedMarkdownImage.payload.url, droppedMarkdownImage.payload.url]);
  check('Markdown pasted and dropped images both use the unified AVIF upload service',
    pastedMarkdownImage.response.status() === 200 &&
    droppedMarkdownImage.response.status() === 200 &&
    pastedMarkdownImage.payload.media_type === 'image/avif' &&
    droppedMarkdownImage.payload.media_type === 'image/avif' &&
    await markdownEditor.locator('img').count() >= 2 &&
    insertedImageOrder[0] >= 0 && insertedImageOrder[1] > insertedImageOrder[0] &&
    await dropMarker.isVisible(),
    { pasted: pastedMarkdownImage.payload, dropped: droppedMarkdownImage.payload, insertedImageOrder });

  await markdownEditor.getByRole('button', { name: '预览', exact: true }).click();
  await markdownEditor.locator('[aria-label="Markdown 预览"]').waitFor({ state: 'visible' });
  const previewText = await markdownEditor.locator('[aria-label="Markdown 预览"]').innerText();
  await capture(teacher, '06-markdown-preview');
  check('Markdown editor provides an independent preview mode',
    previewText.includes('Markdown source mode marker') && previewText.includes('Synthetic lesson') && previewText.replace(/\s+/g, ' ').includes(pasteSentence),
    { previewText });
  await markdownEditor.getByRole('button', { name: '编辑', exact: true }).click();
  await teacher.locator('[aria-label="editable markdown"]').waitFor({ state: 'visible' });
  await teacher.locator('.course-author-conditions summary').click();
  await teacher.getByLabel('最低阅读秒数').fill('0');
  const itemResponsePromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/collections/${result.ids.collectionId}/items`);
  await teacher.getByRole('button', { name: '保存内容' }).click();
  const itemResponse = await itemResponsePromise;
  result.ids.itemId = (await itemResponse.json()).id;
  await teacher.waitForFunction(title => document.body.innerText.includes(title), lessonName);

  const draftMenu=teacher.locator('.course-author-save .course-draft-actions');
  const openCourseDraftMenu=async()=>{
    if(!await draftMenu.evaluate(menu=>menu.open))await draftMenu.locator('summary').click();
    return draftMenu;
  };
  const discardCourseDraft=async()=>{
    await (await openCourseDraftMenu()).getByRole('button',{name:'放弃草稿',exact:true}).click();
    await teacher.getByRole('dialog',{name:'放弃当前草稿'}).getByRole('button',{name:'确认放弃',exact:true}).click();
  };
  const lessonRow = () => teacher.locator('.content-row').filter({ hasText: lessonName });
  await lessonRow().getByRole('button', { name: '编辑' }).click();
  await teacher.locator('[aria-label="editable markdown"]').fill('This synthetic lesson is the second revision and still explains why explicit types help reviewers understand a program.');
  const revisionTwoPromise = teacher.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `/api/v1/collections/${result.ids.collectionId}/items/${result.ids.itemId}`);
  await teacher.getByRole('button', { name: '保存内容' }).click();
  const revisionTwoResponse = await revisionTwoPromise;
  await teacher.waitForFunction(title => document.body.innerText.includes(title), lessonName);

  await lessonRow().getByRole('button', { name: '编辑' }).click();
  await teacher.locator('[aria-label="editable markdown"]').fill('This synthetic lesson is the third revision and keeps the explicit-type review guidance.');
  const revisionThreePromise = teacher.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `/api/v1/collections/${result.ids.collectionId}/items/${result.ids.itemId}`);
  await teacher.getByRole('button', { name: '保存内容' }).click();
  const revisionThreeResponse = await revisionThreePromise;
  await teacher.waitForFunction(title => document.body.innerText.includes(title), lessonName);

  const revisionPath = '**/api/v1/collections/'+result.ids.collectionId+'/items/'+result.ids.itemId+'/revisions';
  const unavailableRevisions=route=>{unavailableRevisionUrl=route.request().url();return route.fulfill({status:503,json:{error:'修订历史读取失败'}});};
  await teacher.route(revisionPath,unavailableRevisions);
  await lessonRow().getByRole('button', { name: '修订历史' }).click();
  const revisionDialog=teacher.getByRole('dialog',{name:'修订历史',exact:true});
  await revisionDialog.getByRole('alert').filter({hasText:'修订历史读取失败'}).waitFor();
  await teacher.unroute(revisionPath,unavailableRevisions);
  await revisionDialog.getByRole('button',{name:'重新加载',exact:true}).click();
  await teacher.waitForFunction(() => document.body.innerText.includes('修订 3 · 当前版本') && document.body.innerText.includes('修订 2') && document.body.innerText.includes('修订 1'));
  unavailableRevisionUrl='';
  await capture(teacher, '07-revision-history');
  const revisionHistoryText = await revisionDialog.innerText();
  check('revision history records all three lesson revisions',
    revisionTwoResponse.status() === 200 && revisionThreeResponse.status() === 200 &&
    revisionHistoryText.includes('修订 3 · 当前版本') && revisionHistoryText.includes('修订 2') && revisionHistoryText.includes('修订 1'),
    { revisionHistoryText });
  const revisionViewport=teacher.viewportSize();
  await teacher.setViewportSize({width:393,height:852});
  await revisionDialog.getByText('修订 1', { exact: true }).click();
  check('revision history is contained in the mobile viewport',await revisionDialog.evaluate(dialog=>{const rect=dialog.getBoundingClientRect();return rect.left>=0&&rect.right<=innerWidth+1&&rect.bottom<=innerHeight+1&&dialog.scrollWidth<=dialog.clientWidth+1;}));
  await capture(teacher,'07-revision-history-mobile');
  if(revisionViewport)await teacher.setViewportSize(revisionViewport);
  await revisionDialog.locator('details[open]').getByRole('button', { name: '在编辑器中恢复此版本' }).click();
  await teacher.locator('[aria-label="editable markdown"]').waitFor({ state: 'visible' });
  const restoredRevisionText = await teacher.locator('[aria-label="editable markdown"]').evaluate(element =>
    'value' in element ? element.value : element.innerText
  );
  const normalizedRestoredRevisionText = restoredRevisionText.replace(/\s+/g, ' ').trim();
  check('revision one can be restored into the editor without overwriting the current revision',
    normalizedRestoredRevisionText.includes('This synthetic lesson explains why explicit types help reviewers understand a program.'),
    { restoredRevisionText });
  await discardCourseDraft();

  const localDraftText = `Local autosave draft ${suffix}: keep this only in the browser.`;
  await lessonRow().getByRole('button', { name: '编辑' }).click();
  await teacher.locator('[aria-label="editable markdown"]').waitFor({ state: 'visible' });
  await teacher.locator('[aria-label="editable markdown"]').fill(localDraftText);
  const teacherId=await teacher.evaluate(async()=>{const response=await fetch('/api/v1/me');return (await response.json()).user.id;});
  const localDraftKey='smartcourse-course-draft:'+teacherId+':'+result.ids.collectionId+':'+result.ids.itemId;
  // Wait for the exact persisted content rather than a transient status label
  // that can be superseded by other authoring status messages.
  await teacher.waitForFunction(({key,text})=>{
    const raw=localStorage.getItem(key);
    if(!raw)return false;
    const value=JSON.parse(raw).value;
    return value?.blocks?.some(block=>block.kind==='markdown'&&block.markdown?.includes(text))===true;
  },{key:localDraftKey,text:localDraftText});
  check('local course drafts are scoped to the signed-in account',await teacher.evaluate(key=>!!localStorage.getItem(key),localDraftKey));
  await teacher.getByRole('button',{name:'退出编辑',exact:true}).click();
  teacher.once('dialog', dialog => { void dialog.accept(); });
  await lessonRow().getByRole('button', { name: '编辑' }).click();
  await teacher.locator('[aria-label="editable markdown"]').waitFor({ state: 'visible' });
  const recoveredLocalDraft = await teacher.locator('[aria-label="editable markdown"]').evaluate(element =>
    'value' in element ? element.value : element.innerText
  );
  await capture(teacher, '08-recovered-draft');
  check('course editor autosaves and restores an unsaved local draft',
    recoveredLocalDraft.includes(localDraftText),
    { recoveredLocalDraft });
  await discardCourseDraft();

  const archivedDraft = `Archived draft ${suffix}`;
  await lessonRow().getByRole('button',{name:'编辑'}).click();
  await teacher.locator('[aria-label="editable markdown"]').fill(archivedDraft);
  await teacher.getByRole('button',{name:'退出编辑',exact:true}).click();
  teacher.once('dialog',dialog=>dialog.dismiss());
  await lessonRow().getByRole('button',{name:'编辑'}).click();
  await (await openCourseDraftMenu()).getByRole('button',{name:'草稿历史',exact:true}).click();
  await teacher.getByRole('dialog',{name:'本地草稿历史'}).getByRole('button',{name:'恢复',exact:true}).first().click();
  check('declining draft restoration retains the draft in history',(await teacher.locator('[aria-label="editable markdown"]').innerText()).includes(archivedDraft));
  await discardCourseDraft();

  const quickDraft = `Immediate local draft ${suffix}`;
  await lessonRow().getByRole('button', { name: '编辑' }).click();
  await teacher.locator('[aria-label="editable markdown"]').fill(quickDraft);
  await teacher.getByRole('button',{name:'退出编辑',exact:true}).click();
  teacher.once('dialog', dialog => { void dialog.accept(); });
  await lessonRow().getByRole('button', { name: '编辑' }).click();
  await teacher.locator('[aria-label="editable markdown"]').waitFor({ state: 'visible' });
  check('leaving the editor immediately preserves the latest local draft',
    (await teacher.locator('[aria-label="editable markdown"]').innerText()).includes(quickDraft));
  await discardCourseDraft();

  const restoredAssetId='00000000-0000-4000-8000-000000000125';
  const restoredAssetPath='**/api/v1/assets/'+restoredAssetId+'/metadata';
  let restoredAssetState='processing',restoredAssetReads=0,restoredAssetStreams=0;
  let deliverRestoredAsset,observeRestoredAssetStream;
  const restoredAssetTerminal=new Promise(resolve=>{deliverRestoredAsset=resolve;});
  const restoredAssetSubscribed=new Promise(resolve=>{observeRestoredAssetStream=resolve;});
  const restoredAssetMetadata=route=>{
    restoredAssetReads++;
    return route.fulfill({json:{id:restoredAssetId,name:'恢复的文档.pdf',media_type:'application/pdf',size:1,metadata:{},state:restoredAssetState}});
  };
  const restoredAssetEvents=async route=>{
    restoredAssetStreams++;
    observeRestoredAssetStream();
    await restoredAssetTerminal;
    return route.fulfill({status:200,contentType:'text/event-stream',
      headers:{'cache-control':'no-store, no-transform'},
      body:[{id:restoredAssetId,status:'running'},{id:restoredAssetId,status:'completed'}]
        .map(value=>'event: job\ndata: '+JSON.stringify(value)+'\n\n').join('')});
  };
  await teacher.route(restoredAssetPath,restoredAssetMetadata);
  await teacher.route(restoredAssetPath+'/events',restoredAssetEvents);
  try{
    await teacher.evaluate(async ({teacherId,collectionId,itemId,assetId})=>{
      const response=await fetch('/api/v1/collections/'+collectionId+'/items');
      if(!response.ok)throw new Error('Cannot read course fixture');
      const item=(await response.json()).items.find(value=>value.id===itemId);
      localStorage.setItem('smartcourse-course-draft:'+teacherId+':'+collectionId+':'+itemId,
        JSON.stringify({updated_at:new Date().toISOString(),base_revision:item.content_revision,
          value:{...item,blocks:[...item.blocks,{id:crypto.randomUUID(),kind:'document',asset_id:assetId}]}}));
    },{teacherId,collectionId:result.ids.collectionId,itemId:result.ids.itemId,assetId:restoredAssetId});
    teacher.once('dialog',dialog=>dialog.accept());
    await lessonRow().getByRole('button',{name:'编辑'}).click();
    const restoredDoc=teacher.locator('.course-block-card[data-block-kind="document"]');
    await restoredDoc.getByRole('button',{name:/^\d+\. 文档$/}).click();
    const assetStatus=restoredDoc.locator('.course-block-asset').getByRole('status');
    await assetStatus.filter({hasText:'正在准备'}).waitFor();
    check('restored course draft cannot be saved before its attachment is ready',await teacher.getByRole('button',{name:'保存内容'}).isDisabled());
    await Promise.race([restoredAssetSubscribed,teacher.waitForTimeout(5000).then(()=>{throw new Error('restored asset did not subscribe to SSE');})]);
    // Stay unready longer than the former 2 s fallback interval before publishing.
    await teacher.waitForTimeout(2300);
    check('restored course attachment remains subscribed without polling',restoredAssetReads===1&&restoredAssetStreams===1,
      {reads:restoredAssetReads,streams:restoredAssetStreams});
    restoredAssetState='ready';
    deliverRestoredAsset();
    await assetStatus.filter({hasText:'已就绪'}).waitFor();
    check('restored course draft becomes saveable after attachment processing',await teacher.getByRole('button',{name:'保存内容'}).isEnabled());
    check('restored course metadata is loaded once after the terminal SSE',restoredAssetReads===2&&restoredAssetStreams===1,
      {reads:restoredAssetReads,streams:restoredAssetStreams});
    await discardCourseDraft();
  }finally{
    deliverRestoredAsset();
    await teacher.unroute(restoredAssetPath+'/events',restoredAssetEvents);
    await teacher.unroute(restoredAssetPath,restoredAssetMetadata);
  }

  await lessonRow().getByRole('button', { name: '编辑' }).click();
  await teacher.locator('[aria-label="editable markdown"]').fill('Draft when browser storage is unavailable');
  await teacher.evaluate(()=>{const original=Storage.prototype.setItem;window.__restoreDraftStorage=()=>{Storage.prototype.setItem=original;delete window.__restoreDraftStorage;};Storage.prototype.setItem=function(key,value){if(key.startsWith('smartcourse-course-draft:'))throw new DOMException('Storage unavailable','QuotaExceededError');return original.call(this,key,value);};});
  await teacher.getByRole('button',{name:'我的教学班',exact:true}).click();
  const draftStorageMessage=teacher.getByText('浏览器无法保存本地草稿。请保存课程内容，或明确放弃草稿后退出编辑。',{exact:true});
  const courseAuthorWorkspace=teacher.locator('main.workspace').filter({has:teacher.locator('.course-author-page')});
  await courseAuthorWorkspace.getByRole('alert').and(draftStorageMessage).waitFor({state:'visible'});
  check('workspace navigation preserves the editor when local storage fails',await teacher.locator('[aria-label="editable markdown"]').isVisible());
  await teacher.evaluate(()=>window.__restoreDraftStorage());
  await discardCourseDraft();

  const publishResponsePromise = teacher.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `/api/v1/collections/${result.ids.collectionId}`);
  await teacher.getByRole('button', { name: '发布集合' }).click();
  const publishResponse = await publishResponsePromise;
  check('teacher creates and publishes a Markdown lesson through the UI', collectionResponse.status() === 200 && itemResponse.status() === 200 && publishResponse.status() === 200, { collectionId: result.ids.collectionId, itemStatus: itemResponse.status(), publishStatus: publishResponse.status() });

  await teacher.getByRole('button',{name:'集合设置',exact:true}).click();
  const descriptionInput=teacher.getByRole('textbox',{name:'集合介绍',exact:true});
  const collectionDescription=await descriptionInput.inputValue();
  await descriptionInput.fill(collectionDescription+' updated');
  const saveCollectionResponse=teacher.waitForResponse(response=>response.request().method()==='PATCH'&&new URL(response.url()).pathname===`/api/v1/collections/${result.ids.collectionId}`);
  await teacher.getByRole('button',{name:'保存集合设置',exact:true}).click();
  const savedCollectionStatus=(await saveCollectionResponse).status();
  await teacher.getByText('设置已保存。',{exact:true}).waitFor();
  check('editing a published collection preserves publication', savedCollectionStatus===200 && await teacher.getByRole('button',{name:'取消发布',exact:true}).isVisible());
  await teacher.getByRole('button',{name:'集合设置',exact:true}).click();
  await capture(teacher, '09-course-library');
  await teacher.getByRole('button', { name: '返回内容库' }).click();
  await teacher.getByRole('button', { name: '创建集合' }).click();
  await teacher.getByLabel('名称').fill(resourceName);
  await teacher.getByLabel('集合类型').selectOption('resource');
  await teacher.getByLabel('介绍').fill('Synthetic resource collection for permission and discussion checks.');
  const resourceCollectionPromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/collections');
  await teacher.getByRole('button', { name: '创建集合', exact: true }).last().click();
  const resourceCollectionResponse = await resourceCollectionPromise;
  result.ids.resourceCollectionId = (await resourceCollectionResponse.json()).id;
  await teacher.getByRole('button', { name: new RegExp(resourceName) }).click();
  await teacher.getByRole('button', { name: '添加内容' }).click();
  const resourceMarkdown=await addCourseMarkdown();
  await courseAuthorTitle.fill(resourceItemName);
  await resourceMarkdown.fill('This resource note is used to verify resource discussion access.');
  await teacher.locator('.course-author-conditions summary').click();
  await teacher.getByLabel('最低阅读秒数').fill('0');
  const resourceItemPromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/collections/${result.ids.resourceCollectionId}/items`);
  await teacher.getByRole('button', { name: '保存内容' }).click();
  const resourceItemResponse = await resourceItemPromise;
  result.ids.resourceItemId = (await resourceItemResponse.json()).id;

  if (!config.pdfFixturePath) throw new Error('UI configuration is missing pdfFixturePath.');
  await teacher.getByRole('button', { name: '添加内容' }).click();
  await courseAuthorTitle.fill(pdfTitle);
  await teacher.getByRole('button',{name:'添加文档',exact:true}).click();
  const pdfBlock=teacher.locator('.course-block-card[data-block-kind="document"]');
  const pdfUploadPromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/assets');
  await pdfBlock.getByLabel('上传文档',{exact:true}).setInputFiles(config.pdfFixturePath);
  const pdfUploadResponse = await pdfUploadPromise;
  const pdfUpload = await pdfUploadResponse.json();
  check('PDF upload returns an asset',pdfUploadResponse.ok()&&Boolean(pdfUpload.id),{status:pdfUploadResponse.status(),state:pdfUpload.state});
  result.ids.pdfAssetId = pdfUpload.id;
  await pdfBlock.locator('.course-block-asset').getByRole('status').filter({hasText:'已就绪'}).waitFor();
  await (await addCourseMarkdown()).fill('Synthetic PDF document used for repeatable PDF.js rendering checks.');
  await teacher.locator('.course-author-conditions summary').click();
  await teacher.getByLabel('最低阅读秒数').fill('0');
  await capture(teacher, '10-document-upload');
  const pdfItemPromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/collections/${result.ids.resourceCollectionId}/items`);
  await teacher.getByRole('button', { name: '保存内容' }).click();
  const pdfItemResponse = await pdfItemPromise;
  result.ids.pdfItemId = (await pdfItemResponse.json()).id;
  const savedPdfBlocks=pdfItemResponse.request().postDataJSON().blocks;
  check('teacher uploads a ready PDF and adds it to the resource collection',
    pdfUploadResponse.status() === 200 && pdfUpload.media_type === 'application/pdf' && pdfUpload.state === 'ready' &&
    pdfItemResponse.status() === 200 && Boolean(result.ids.pdfItemId) &&
    savedPdfBlocks.some(block=>block.kind==='document'&&block.asset_id===pdfUpload.id),
    { uploadStatus: pdfUploadResponse.status(), pdfUpload, itemStatus: pdfItemResponse.status() });


  if (config.realVideoFixturePath) {
    check('real media fixture is restricted to a disposable loopback class', new URL(origin).origin === 'http://localhost:5174' &&
      /^it-ui-e2e-teacher-[a-f0-9]{8}$/.test(config.users.teacher.username) &&
      /^it-ui-e2e-student-[a-f0-9]{8}$/.test(config.users.student.username) &&
      typeof verifyEncodedBytes === 'function');
    await teacher.getByRole('button', { name: '添加内容', exact: true }).click();
    await courseAuthorTitle.fill(videoTitle);
    await teacher.getByRole('button', { name: '添加视频', exact: true }).click();
    const block=teacher.locator('.course-block-card[data-block-kind="video"]');
    await block.getByRole('button',{name:'选择视频文件',exact:true}).click();
    // The subtitle picker is already mounted while the actual video uploader loads.
    const uploader=block.locator('.video-upload');
    await uploader.locator('input[type=file][aria-label="视频文件"]').waitFor({state:'attached'});
    const fileChooser=teacher.waitForEvent('filechooser');
    await uploader.getByRole('button',{name:'选择视频文件',exact:true}).click();
    const selectedVideo=await fileChooser;
    check('the visible video chooser targets the video input, not the subtitle input',
      await selectedVideo.element().getAttribute('aria-label')==='视频文件');
    await selectedVideo.setFiles(config.realVideoFixturePath);
    await uploader.getByText(/synthetic-source\.mp4/).waitFor();
    await block.getByRole('checkbox',{name:'优化视频编码',exact:true}).check();
    await block.getByLabel('编码位置',{exact:true}).selectOption('server');
    await block.getByLabel('编码器',{exact:true}).selectOption('libvpx-vp9',{timeout:45000});
    await block.getByLabel('CRF 质量参数',{exact:true}).fill('30');
    await block.getByLabel('编码速度与努力程度').selectOption('5');
    const uploadAction=uploader.getByRole('button',{name:'上传视频',exact:true});
    check('the selected fixture and full server VP9 settings enable normal upload',await uploadAction.isEnabled());
    const isEncode=url=>url.origin===origin&&/^\/api\/v1\/assets\/[^/]+\/encode$/.test(url.pathname);
    const isUpload=url=>url.origin===origin&&/^\/api\/v1\/(?:assets|(?:storage\/)?uploads\/[^/]+\/complete)$/.test(url.pathname);
    let releaseEncode, markEncode;
    const authorGate=new Promise(resolve=>{releaseEncode=resolve;});
    const reachedEncode=new Promise(resolve=>{markEncode=resolve;});
    const activeEncodeRoutes=new Set(), routeErrors=[];
    let heldEncodePath=null;
    const holdEncode=route=>{
      const request=route.request(), method=request.method(), path=new URL(request.url()).pathname;
      const task=(async()=>{
        if(method==='POST'){
          if(heldEncodePath===null){heldEncodePath=path;markEncode(path);}
          await authorGate;
        }
        await route.continue();
      })().catch(error=>{routeErrors.push({method,path,error:String(error)});});
      activeEncodeRoutes.add(task);
      return task.finally(()=>activeEncodeRoutes.delete(task));
    };
    const drainEncodeRoutes=async()=>{
      while(activeEncodeRoutes.size)await Promise.all([...activeEncodeRoutes]);
    };
    await teacher.route(isEncode,holdEncode);
    const uploadPromise=teacher.waitForResponse(r=>r.request().method()==='POST'&&isUpload(new URL(r.url())),{timeout:40000});
    const encodePromise=teacher.waitForResponse(r=>r.request().method()==='POST'&&isEncode(new URL(r.url())),{timeout:90000});
    // Attach handlers now so an earlier assertion/timeout cannot leave a rejected promise unhandled.
    uploadPromise.catch(()=>{});encodePromise.catch(()=>{});
    let original, primaryVideoError, busyDiagnostic;
    try{
      await uploadAction.click();
      const reply=await uploadPromise;
      original=await reply.json();
      check('real upload completes and yields source asset A',reply.ok()&&Boolean(original.id)&&/^video\//.test(original.media_type),{status:reply.status(),source:original.id});
      // Completion of the encode response cannot satisfy this gate: a response without
      // the paused request means interception was missed. Its timeout still bounds the wait.
      const heldPath=await Promise.race([reachedEncode,encodePromise.then(()=>null)]);
      check('the browser is holding the real encode request for source A',heldPath==='/api/v1/assets/'+original.id+'/encode');
      await block.getByRole('progressbar',{name:'视频处理进度'}).and(block.locator('progress[value="100"]')).waitFor({timeout:5000});
      check('uploaded bytes do not mean the output video is ready',
        await block.getByRole('progressbar',{name:'视频处理进度'}).getAttribute('value')==='100' &&
        await block.getByRole('button',{name:'处理中…',exact:true}).isDisabled() &&
        await teacher.getByRole('button',{name:'保存内容',exact:true}).isDisabled() &&
        await block.locator('.course-block-asset').count()===0);
    }catch(error){
      primaryVideoError=error;
      busyDiagnostic=await teacher.evaluate(()=>{
        const video=document.querySelector('.course-block-card[data-block-kind="video"]');
        return {
          progress:[...(video?.querySelectorAll('progress')||[])].map(element=>element.getAttribute('value')),
          videoButtons:[...(video?.querySelectorAll('button')||[])].map(button=>({text:button.textContent.trim(),disabled:button.disabled})),
          saveDisabled:[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='保存内容')?.disabled,
          readyVideoAssets:video?.querySelectorAll('.course-block-asset').length
        };
      }).catch(error=>({snapshotError:String(error)}));
    }finally{
      // Finish our continuations before removing interception or closing the browser.
      releaseEncode();
      await drainEncodeRoutes();
      try{await teacher.unroute(isEncode,holdEncode);}
      catch(error){routeErrors.push({phase:'unroute',error:String(error)});}
      await drainEncodeRoutes();
    }
    if(primaryVideoError){
      primaryVideoError.message+='; encode diagnostic: '+JSON.stringify({heldEncodePath,busyDiagnostic,routeErrors});
      throw primaryVideoError;
    }
    check('the held encode routes complete without interception errors',routeErrors.length===0,{heldEncodePath,routeErrors});
    const encodeResponse=await encodePromise,job=await encodeResponse.json(),options=encodeResponse.request().postDataJSON();
    check('the original uploaded asset enters full real VP9 worker queue',
      encodeResponse.ok()&&new URL(encodeResponse.url()).pathname==='/api/v1/assets/'+original.id+'/encode' &&
      options.encoder==='libvpx-vp9'&&options.sample_seconds==null&&Boolean(job.job_id)&&Boolean(job.asset_id)&&job.asset_id!==original.id,
      {status:encodeResponse.status(),source:original.id,output:job.asset_id,job:job.job_id});
    await block.getByText(/视频已上传|编码结果不小于原文件，请选择最终版本/).first().waitFor({timeout:120000});
    const choose=block.getByRole('button',{name:'采用优化版本',exact:true});
    if(await choose.isVisible())await choose.click();
    const assetPath='/api/v1/assets/'+job.asset_id;
    const jobResponse=await teacher.request.get(origin+'/api/v1/jobs/'+job.job_id);
    const status=await jobResponse.json();
    const metadataResponse=await teacher.request.get(origin+assetPath+'/metadata');
    const metadata=await metadataResponse.json();
    check('real server worker reports completed and a distinct ready VP9 output',
      jobResponse.ok()&&status.id===job.job_id&&status.kind==='video'&&status.status==='completed'&&
      status.result?.asset_id===job.asset_id&&status.result?.sample_seconds==null&&Number(status.result?.size)>0&&
      String(status.log).includes('video start encoder=libvpx-vp9 sample_seconds=full') &&
      String(status.log).includes('video completed size=')&&metadataResponse.ok()&&metadata.id===job.asset_id&&
      metadata.state==='ready'&&metadata.media_type==='video/webm'&&metadata.metadata?.codec==='vp9'&&
      metadata.metadata?.source_asset_id===original.id,
      {status:status.status,assetId:metadata.id,state:metadata.state,codec:metadata.metadata?.codec});
    const outputResponse=await teacher.request.get(origin+assetPath);
    check('real encoded bytes are returned',outputResponse.ok());
    const observed=await verifyEncodedBytes(await outputResponse.body());
    check('independent ffprobe sees 640x360 VP9 in the actual output bytes',
      observed.codec==='vp9'&&observed.width===640&&observed.height===360,observed);
    const videoConditions=teacher.locator('.course-author-conditions');
    await videoConditions.locator('summary').click();
    const videoCompletion=videoConditions.getByLabel('完成观看比例（%）',{exact:true});
    await videoCompletion.waitFor({state:'visible'});
    check('a single uploaded video uses the default 90% viewing condition, not reading seconds',
      await videoCompletion.inputValue()==='90' &&
      await videoConditions.getByLabel('最低阅读秒数',{exact:true}).count()===0);
    const itemPromise=teacher.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/v1/collections/'+result.ids.resourceCollectionId+'/items');
    await teacher.getByRole('button',{name:'保存内容',exact:true}).click();
    const itemResponse=await itemPromise,item=await itemResponse.json();
    const savedVideo=itemResponse.request().postDataJSON();
    check('the teacher saves the encoded output and its viewing condition, not the input or a trial',
      itemResponse.ok()&&Boolean(item.id)&&savedVideo.completion_ratio===0.9&&
      savedVideo.blocks.some(value=>value.kind==='video'&&value.asset_id===job.asset_id));
    result.ids.videoChain={source:original.id,output:job.asset_id,job:job.job_id,item:item.id};
  }

  const resourcePublishPromise = teacher.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `/api/v1/collections/${result.ids.resourceCollectionId}`);
  await teacher.getByRole('button', { name: '发布集合' }).click();
  const resourcePublishResponse = await resourcePublishPromise;
  check('teacher creates and publishes a resource collection through the UI',
    resourceCollectionResponse.status() === 200 && resourceItemResponse.status() === 200 && resourcePublishResponse.status() === 200,
    { collectionId: result.ids.resourceCollectionId, itemId: result.ids.resourceItemId });

  await capture(teacher, '11-resource-library');

  // Hold the previous collection response until another collection is visible.
  await teacher.getByRole('button', { name: '返回内容库' }).click();
  const oldItemsPath = `/api/v1/collections/${result.ids.collectionId}/items`;
  const oldItemsMatch = url => url.pathname === oldItemsPath;
  let releaseOldItems, markOldItemsHeld, markOldItemsFinished;
  const oldItemsGate = new Promise(resolve => { releaseOldItems = resolve; });
  const oldItemsHeld = new Promise(resolve => { markOldItemsHeld = resolve; });
  const oldItemsFinished = new Promise(resolve => { markOldItemsFinished = resolve; });
  const holdOldItems = async route => {
    try {
      const response = await route.fetch();
      markOldItemsHeld();
      await oldItemsGate;
      // The browser may have cancelled this request when the collection was closed.
      await route.fulfill({ response }).catch(() => {});
    } finally {
      markOldItemsFinished();
    }
  };
  await teacher.route(oldItemsMatch, holdOldItems);
  try {
    await teacher.getByRole('button', { name: new RegExp(collectionName) }).click();
    await oldItemsHeld;
    await teacher.getByRole('button', { name: '返回内容库' }).click();
    await teacher.getByRole('button', { name: new RegExp(resourceName) }).click();
    await teacher.getByRole('heading', { name: resourceItemName, exact: true }).waitFor();
    releaseOldItems();
    await oldItemsFinished;
    await teacher.waitForTimeout(200);
    check('a superseded collection request cannot replace the visible resource list',
      await teacher.getByRole('heading', { name: resourceItemName, exact: true }).isVisible() &&
      await teacher.getByRole('heading', { name: lessonName, exact: true }).count() === 0);
  } finally {
    releaseOldItems();
    await teacher.unroute(oldItemsMatch, holdOldItems);
  }

  await teacher.getByRole('button', { name: '我的教学班' }).click();
  for(const width of [761,1024,1150,1440]){
    await teacher.setViewportSize({width,height:800});
    const filters=teacher.locator('.class-directory-filters');await filters.waitFor();
    check('class directory controls fit and align at '+width+'px',await filters.evaluate(el=>{const r=el.getBoundingClientRect(),fields=[...el.querySelectorAll('input,select')].map(x=>x.getBoundingClientRect());return document.documentElement.scrollWidth<=innerWidth+1&&fields.every(f=>f.left>=r.left-1&&f.right<=r.right+1&&Math.abs(f.height-44)<=1)&&fields.every((f,i)=>fields.slice(i+1).every(g=>Math.abs(f.top-g.top)<2||f.bottom<=g.top+1||g.bottom<=f.top+1));}));
    if(width===1150)await capture(teacher,'11a-class-directory-intermediate');
  }
  await teacher.getByRole('button', { name: new RegExp(className) }).click();
  await teacher.setViewportSize({width:390,height:720});
  const classTabs=teacher.getByRole('tablist',{name:'教学班功能',exact:true});
  await classTabs.waitFor();
  await teacher.getByRole('button',{name:'查看更多教学班功能'}).click();
  check('mobile classroom navigation scrolls through functions without increasing page width',await classTabs.evaluate(el=>el.scrollLeft>0&&el.scrollHeight<=72&&document.documentElement.scrollWidth<=innerWidth+1));
  await teacher.getByLabel('快速选择教学班功能',{exact:true}).selectOption({label:'教学班设置'});
  await capture(teacher,'12a-classroom-navigation-mobile');
  check('active classroom tab stays within the mobile navigation rail',await classTabs.evaluate(el=>{const a=el.querySelector('[aria-selected=true]').getBoundingClientRect(),b=el.getBoundingClientRect();return a.left>=b.left-1&&a.right<=b.right+1;}));
  await teacher.setViewportSize({width:1440,height:900});
  const classSettings = teacher.locator('.panel').filter({has:teacher.getByRole('button',{name:'保存设置',exact:true})}).filter({has:teacher.getByLabel('归档教学班',{exact:true})});
  const originalDescription = await classSettings.getByRole('textbox',{name:'介绍',exact:true}).inputValue();
  await classSettings.getByRole('textbox',{name:'介绍',exact:true}).fill(originalDescription+' draft');
  teacher.once('dialog', dialog => dialog.dismiss());
  await teacher.getByRole('button',{name:'共享内容库',exact:true}).click();
  check('global navigation preserves unsaved classroom settings when declined', await classSettings.getByRole('textbox',{name:'介绍',exact:true}).inputValue()===originalDescription+' draft');
  teacher.once('dialog', dialog => dialog.dismiss());
  await teacher.getByRole('tab',{name:'教学班设置'}).press('Home');
  check('cancelled keyboard tab navigation preserves selected tab and focus', await teacher.getByRole('tab',{name:'教学班设置'}).getAttribute('aria-selected')==='true' && await teacher.getByRole('tab',{name:'教学班设置'}).evaluate(element=>element===document.activeElement));
  teacher.once('dialog', dialog => dialog.accept());
  await teacher.getByRole('tab',{name:'课程与资料'}).click();
  await teacher.getByRole('tab',{name:'教学班设置'}).click();
  check('confirmed tab navigation discards unsaved classroom settings', await classSettings.getByRole('textbox',{name:'介绍',exact:true}).inputValue()===originalDescription);
  await teacher.getByRole('tab',{name:'课程与资料'}).click();
  await teacher.getByRole('tab', { name: '课程与资料' }).click();
  await teacher.locator('summary').filter({hasText:'关联共享集合'}).click();
  await teacher.getByLabel('共享集合',{exact:true}).selectOption(result.ids.collectionId);
  await capture(teacher, '12-class-collection-link');
  const associationPromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/classes/${result.ids.classId}/collections`);
  await teacher.getByRole('button', { name: '关联', exact: true }).click();
  const associationResponse = await associationPromise;
  check('teacher associates the course collection with the class', associationResponse.status() === 200, { status: associationResponse.status() });
  await teacher.getByLabel('共享集合',{exact:true}).selectOption(result.ids.resourceCollectionId);
  const resourceAssociationPromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/classes/${result.ids.classId}/collections`);
  await teacher.getByRole('button', { name: '关联', exact: true }).click();
  const resourceAssociationResponse = await resourceAssociationPromise;
  check('teacher associates the resource collection with the class', resourceAssociationResponse.status() === 200, { status: resourceAssociationResponse.status() });

  await teacher.getByRole('button', { name: new RegExp(resourceName) }).click();
  await teacher.getByRole('button', { name: '教学班关联设置' }).click();
  const openAtValue = await teacher.evaluate(() => {
    const d = new Date(Date.now() - 60 * 60 * 1000);
    const p = value => String(value).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  });
  await teacher.getByLabel('开放时间（留空立即开放）').fill(openAtValue);
  await teacher.getByLabel('集合排序').fill('7');
  const allowDownloadToggle = teacher.getByLabel('显示原文件下载入口');
  if (await allowDownloadToggle.isChecked()) await allowDownloadToggle.uncheck();
  await capture(teacher, '13-class-collection-settings');
  const settingsSavePromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/classes/${result.ids.classId}/collections`);
  await teacher.getByRole('button', { name: '保存关联设置' }).click();
  const settingsSaveResponse = await settingsSavePromise;
  await teacher.getByRole('button',{name:'保存关联设置',exact:true}).waitFor({state:'hidden'});
  await teacher.getByRole('button', { name: '← 全部集合' }).click();
  await teacher.getByRole('button', { name: new RegExp(resourceName) }).click();
  await teacher.getByRole('button', { name: '教学班关联设置' }).click();
  const persistedOpenAt = await teacher.getByLabel('开放时间（留空立即开放）').inputValue();
  const persistedPosition = await teacher.getByLabel('集合排序').inputValue();
  const persistedAllowDownload = await teacher.getByLabel('显示原文件下载入口').isChecked();
  check('class collection settings persist after reopening',
    settingsSaveResponse.status() === 200 && persistedOpenAt === openAtValue && persistedPosition === '7' && !persistedAllowDownload,
    { status: settingsSaveResponse.status(), openAtValue, persistedOpenAt, persistedPosition, persistedAllowDownload });
  await teacher.getByRole('button', { name: '教学班关联设置' }).click();
  await teacher.getByRole('button', { name: '← 全部集合' }).click();

  await teacher.getByRole('tab', { name: '成员与入班' }).click();
  const expiry = await teacher.evaluate(() => {
    const d = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  });
  await teacher.getByLabel('有效期至').fill(expiry);
  await teacher.getByLabel('人数上限（可留空）').fill('1');
  await capture(teacher, '14-invite-form');
  const invitePromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/classes/${result.ids.classId}/invites`);
  await teacher.getByRole('button', { name: '创建链接' }).click();
  const inviteResponse = await invitePromise;
  const invitePayload = await inviteResponse.json();
  check('teacher creates a one-use invite link through the UI', inviteResponse.status() === 200 && Boolean(invitePayload.url), { status: inviteResponse.status() });

  await capture(teacher, '15-members-and-invites');
  expectingStudentPermissionDenial = true;
  let resourceBeforeJoin;
  try {
    resourceBeforeJoin = await student.evaluate(async ({ classId, itemId }) => {
      const response = await fetch(`/api/v1/classes/${classId}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_kind: 'resource', item_id: itemId, body: 'must be rejected before joining' }),
      });
      return { status: response.status, body: await response.text() };
    }, { classId: result.ids.classId, itemId: result.ids.resourceItemId });
    await student.waitForTimeout(100);
  } finally {
    expectingStudentPermissionDenial = false;
  }
  check('student cannot post to a class resource before joining the class', resourceBeforeJoin?.status === 403, resourceBeforeJoin);

  await student.goto(invitePayload.url);
  await student.waitForFunction(() => document.body.innerText.includes('已成功加入教学班'), null, { timeout: 10000 });
  await student.getByRole('button', { name: new RegExp(className) }).waitFor({state:'visible'});
  await student.getByRole('button', { name: '问 AI' }).click();
  const homeAi = student.locator('.ai-window[aria-label="问 AI"]');
  await homeAi.getByLabel('辅导教学班').selectOption(result.ids.classId);
  await homeAi.getByLabel('向 AI 提问').fill('Explain one concept from this teaching class without providing an assignment solution.');
  const homeConversation = student.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/assistant/conversations');
  const homeStream = student.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/messages/stream'));
  await homeAi.getByLabel('发送问题').click();
  const homePayload = (await homeConversation).postDataJSON();
  const homeReply = await homeStream;
  await homeAi.locator('.ai-message.assistant p').filter({hasText:/\S/}).first().waitFor({state:'visible',timeout:15000});
  await capture(student, '16-home-ai');
  check('home AI entry creates a conversation in the selected teaching class',
    homePayload.class_id === result.ids.classId && homePayload.item_id === null && homePayload.assessment_id === null && homeReply.ok());
  await homeAi.getByRole('button', {name:'关闭 AI'}).click();
  await student.getByRole('button', { name: new RegExp(className) }).click();
  await student.getByRole('tab', { name: '课程与资料' }).click();
  await student.getByRole('navigation', { name: '课程章节', exact: true }).waitFor();
  check('the only visible course collection opens directly without adding a collection history entry',
    !new URL(student.url()).searchParams.has('collection') &&
    await student.getByRole('button', { name: '← 全部集合', exact: true }).isVisible());
  await student.getByRole('button', { name: lessonName }).click();
  await student.waitForFunction(title => document.body.innerText.includes(title), lessonName);
  const lessonRoute = student.url();
  check('course URL identifies the selected classroom, collection and lesson',new URL(lessonRoute).searchParams.get('class')===result.ids.classId&&new URL(lessonRoute).searchParams.get('item')===result.ids.itemId);
  await student.getByLabel('讨论内容').fill('Unsent discussion draft '+suffix);
  await student.getByRole('tab',{name:'作业与考试',exact:true}).click();
  await student.waitForURL(url=>url.searchParams.get('tab')==='assessments');
  await student.getByRole('tab',{name:'作业与考试',exact:true,selected:true}).waitFor();
  await student.goBack();
  await student.waitForURL(lessonRoute);
  try{await student.getByRole('tab',{name:'课程与资料',exact:true,selected:true}).waitFor();}catch(error){console.error('Course history restoration',await student.evaluate(()=>({url:location.href,history:history.state,tabs:[...document.querySelectorAll('[role=tab]')].map(tab=>({name:tab.textContent,selected:tab.getAttribute('aria-selected')}))})));throw error;}
  await student.locator('.course-list button.selected').filter({hasText:lessonName}).waitFor();
  await student.getByLabel('讨论内容').waitFor();
  check('browser history restores the course and its unsent discussion draft',student.url()===lessonRoute&&await student.getByLabel('讨论内容').inputValue()==='Unsent discussion draft '+suffix);
  await student.goForward();
  await student.waitForURL(url=>url.searchParams.get('tab')==='assessments');
  await student.getByRole('tab',{name:'作业与考试',exact:true,selected:true}).waitFor();
  await student.goBack();
  await student.waitForURL(lessonRoute);
  await student.getByLabel('讨论内容').waitFor();
  check('forward and back restore the same unsent discussion draft',await student.getByLabel('讨论内容').inputValue()==='Unsent discussion draft '+suffix);
  await student.reload();
  await student.getByLabel('讨论内容').waitFor();
  check('reloading a course URL restores the discussion draft',await student.getByLabel('讨论内容').inputValue()==='Unsent discussion draft '+suffix);
  await student.getByRole('tab',{name:'作业与考试',exact:true}).click();
  await student.waitForURL(url=>url.searchParams.get('tab')==='assessments');
  await student.getByRole('tab',{name:'作业与考试',exact:true,selected:true}).waitFor();
  await student.goBack();
  await student.waitForURL(lessonRoute);
  await student.getByRole('tab',{name:'课程与资料',exact:true,selected:true}).waitFor();
  await student.getByLabel('讨论内容').waitFor();
  check('back to the reloaded course entry restores the selected lesson and draft',await student.locator('.course-list button.selected').filter({hasText:lessonName}).count()===1&&await student.getByLabel('讨论内容').inputValue()==='Unsent discussion draft '+suffix);
  await capture(student, '17-lesson-reading');
  const learningPromise = student.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith(`/items/${result.ids.itemId}/learning`));
  await student.getByRole('button', { name: '确认完成' }).click();
  const learningResponse = await learningPromise;
  await student.getByLabel('讨论内容').fill(studentComment);
  await student.evaluate(()=>{
    const setItem=Storage.prototype.setItem,confirm=window.confirm;
    window.__discussionDraftConfirmation='';
    Storage.prototype.setItem=function(key,value){
      if(this===localStorage&&key.startsWith('smartcourse-discussion-draft:'))throw new DOMException('Draft storage unavailable','QuotaExceededError');
      return setItem.call(this,key,value);
    };
    window.confirm=message=>{window.__discussionDraftConfirmation=message;return false;};
    window.__restoreDiscussionDraftStorage=()=>{Storage.prototype.setItem=setItem;window.confirm=confirm;delete window.__restoreDiscussionDraftStorage;};
  });
  try{
    await student.getByRole('tab',{name:'自由讨论',exact:true}).click();
    check('canceling a classroom tab change when draft storage is unavailable retains the discussion draft',
      await student.evaluate(()=>window.__discussionDraftConfirmation.includes('浏览器无法保存讨论草稿'))&&
      student.url()===lessonRoute&&
      await student.getByRole('tab',{name:'课程与资料',exact:true,selected:true}).isVisible()&&
      await student.getByLabel('讨论内容').inputValue()===studentComment);
  }finally{
    await student.evaluate(()=>{window.__restoreDiscussionDraftStorage?.();delete window.__discussionDraftConfirmation;});
  }
  const commentPromise = student.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/classes/${result.ids.classId}/comments`);
  await student.getByRole('button', { name: '发布讨论' }).click();
  const commentResponse = await commentPromise;
  await student.waitForFunction(text => document.body.innerText.includes(text), studentComment);
  check('student joins from the invite, completes the lesson, and posts a comment', learningResponse.status() === 200 && commentResponse.status() === 200, { learningStatus: learningResponse.status(), commentStatus: commentResponse.status(), itemId: result.ids.itemId });

  await capture(student, '18-lesson-discussion');
  await student.getByRole('button', { name: '← 全部集合' }).click();
  await student.getByRole('button', { name: new RegExp(resourceName) }).click();


  if(result.ids.videoChain){
    const state=await contexts.student.storageState();
    const reopened=await browser.newContext({viewport:{width:1440,height:900},storageState:{cookies:state.cookies,origins:[]},serviceWorkers:'block'});
    try{
      const reader=await reopened.newPage();
      await reader.goto(lessonRoute);
      await reader.getByRole('button',{name:'← 全部集合'}).click();
      await reader.getByRole('button',{name:new RegExp(resourceName)}).click();
      await reader.getByRole('button',{name:videoTitle,exact:true}).click();
      await reader.waitForURL(url=>url.searchParams.get('class')===result.ids.classId&&url.searchParams.get('item')===result.ids.videoChain.item);
      const firstRoute=reader.url();
      const identityReply=await reader.request.get(origin+'/api/v1/me');
      const identity=await identityReply.json();
      check('fresh media-reader context belongs to the synthetic student',
        identityReply.ok()&&identity.user?.platform_role==='student'&&identity.user?.username===config.users.student.username);
      const play=async label=>{
        const video=reader.locator('.published-course-block video.course-video').first();
        await video.waitFor({timeout:15000});
        const start=await video.evaluate(v=>{
          v.muted=true;
          const initial=v.currentTime;
          v.play().catch(()=>{}); // playback itself, not this Promise, is the proof
          return initial;
        });
        const handle=await video.elementHandle();
        await reader.waitForFunction(({v,startAt})=>v.readyState>=2&&!v.paused&&!v.seeking&&v.currentTime-startAt>.2,
          {v:handle,startAt:start},{timeout:12000});
        const actual=await video.evaluate(v=>{
          const result={src:v.currentSrc,width:v.videoWidth,height:v.videoHeight,time:v.currentTime};
          v.pause();return result;
        });
        await handle.dispose();
        check(label,new URL(actual.src).origin===origin && new URL(actual.src).pathname==='/api/v1/assets/'+result.ids.videoChain.output &&
          actual.width===640&&actual.height===360&&actual.time-start>.2,{path:new URL(actual.src).pathname,width:actual.width,height:actual.height});
      };
      await play('a fresh student context plays the same published VP9 output');
      await reader.reload({waitUntil:'domcontentloaded'});
      await reader.waitForURL(firstRoute);
      await play('student reload restores the same item and plays the same encoded asset without manual navigation');
      result.videoChainReopen={directUrl:true};
    }finally{await reopened.close();}
  }

  await student.getByRole('button', { name: pdfTitle }).click();
  await student.waitForFunction(() => document.querySelector('input[aria-label="文档页码"]')?.getAttribute('max') === '2', null, { timeout: 15000 });
  await student.locator('.pdf-viewer canvas[aria-label="第 1 页"]').waitFor({ state: 'visible', timeout: 15000 });
  await student.setViewportSize({ width: 1440, height: 900 });
  await student.waitForTimeout(300);
  result.viewports.pdfDesktop = await student.evaluate(() => ({
    viewport: innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    canvases: [...document.querySelectorAll('.pdf-viewer canvas')].map(canvas => {
      const rect = canvas.getBoundingClientRect();
      return { width: rect.width, right: rect.right };
    })
  }));
  await capture(student, '19-pdf-desktop');
  check('PDF.js renders the uploaded PDF on desktop without horizontal page overflow',
    result.viewports.pdfDesktop.canvases.length > 0 && result.viewports.pdfDesktop.documentWidth <= result.viewports.pdfDesktop.viewport,
    result.viewports.pdfDesktop);
  const pdfCanvas = student.locator('.pdf-viewer canvas[aria-label="第 1 页"]');
  const pdfPageInput = student.getByLabel('文档页码');
  const pdfBar=student.getByRole('group',{name:'文档阅读工具',exact:true});
  const morePdf=pdfBar.getByRole('button',{name:'更多文档工具',exact:true});
  const closePdf=student.getByRole('button',{name:'关闭文档工具',exact:true});
  const pdfZoom=student.getByRole('combobox',{name:'文档缩放',exact:true});
  const closePdfIfOpen=async()=>{if(await closePdf.isVisible())await closePdf.click();};
  const openPdfTool=async name=>{
    if(await morePdf.isVisible())await morePdf.click();
    await student.getByRole('button',{name,exact:true}).click();
  };
  const readPdfText=async expected=>{
    await openPdfTool('查看本页文本');
    const text=student.locator('.pdf-text p').filter({hasText:expected});
    await text.waitFor();
    const value=await text.textContent();
    await closePdf.click();
    return value;
  };
  const selectPdfZoom=async value=>{
    if(!await pdfZoom.isVisible())await morePdf.click();
    await pdfZoom.selectOption(value);await closePdfIfOpen();
  };
  check('PDF.js reports the two-page fixture to the page navigation controls',
    await pdfPageInput.getAttribute('max') === '2' && await pdfPageInput.inputValue() === '1',
    { max: await pdfPageInput.getAttribute('max'), value: await pdfPageInput.inputValue() });
  const fitWidthCanvas = await pdfCanvas.evaluate(canvas => canvas.getBoundingClientRect().width);
  await selectPdfZoom('1.5');
  await student.waitForFunction(width => {
    const canvas = document.querySelector('.pdf-viewer canvas[aria-label="第 1 页"]');
    return !!canvas && canvas.getBoundingClientRect().width > width * 1.4;
  }, fitWidthCanvas);
  const zoomedCanvas = await pdfCanvas.evaluate(canvas => canvas.getBoundingClientRect().width);
  await capture(student, '20-pdf-zoom');
  check('PDF.js 150% zoom enlarges the rendered page',
    zoomedCanvas > fitWidthCanvas * 1.4,
    { fitWidthCanvas, zoomedCanvas });
  await selectPdfZoom('1');
  await student.getByRole('button', { name: '下一页' }).click();
  await student.waitForFunction(() => document.querySelector('input[aria-label="文档页码"]')?.value === '2');
  const secondPageText = await readPdfText('SmartCourse PDF.js Second Page Check');
  check('PDF.js next-page navigation renders page 2 text',
    (secondPageText || '').includes('SmartCourse PDF.js Second Page Check'),
    { secondPageText });
  await student.getByRole('button', { name: '上一页' }).click();
  await student.waitForFunction(() => document.querySelector('input[aria-label="文档页码"]')?.value === '1');
  await pdfPageInput.fill('2');
  await pdfPageInput.press('Enter');
  await readPdfText('SmartCourse PDF.js Second Page Check');
  check('PDF.js direct page-number navigation selects page 2',
    await pdfPageInput.inputValue() === '2');
  await pdfPageInput.fill('1');
  await pdfPageInput.press('Tab');
  await readPdfText('SmartCourse PDF.js Preview Check');
  await pdfPageInput.fill('1.5');
  await pdfPageInput.press('Enter');
  check('PDF page navigation rejects fractional page numbers without replacing the current page',
    await pdfPageInput.inputValue() === '1' &&
    (await readPdfText('SmartCourse PDF.js Preview Check')).includes('SmartCourse PDF.js Preview Check'));
  await student.setViewportSize({ width: 390, height: 844 });
  await morePdf.click();
  await student.getByRole('button', { name: '适应宽度', exact: true }).click();
  await closePdf.click();
  await student.waitForFunction(() => {
    const pages = [...document.querySelectorAll('.pdf-viewer canvas')];
    return pages.length > 0 && pages.every(canvas => canvas.getBoundingClientRect().right <= innerWidth + 1);
  });
  result.viewports.pdfMobile = await student.evaluate(() => ({
    viewport: innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    canvases: [...document.querySelectorAll('.pdf-viewer canvas')].map(canvas => {
      const rect = canvas.getBoundingClientRect();
      return { width: rect.width, right: rect.right };
    })
  }));
  await capture(student, '21-pdf-mobile');
  check('PDF.js canvas fits a 390px mobile viewport',
    result.viewports.pdfMobile.canvases.length > 0 &&
    result.viewports.pdfMobile.documentWidth <= result.viewports.pdfMobile.viewport &&
    result.viewports.pdfMobile.canvases.every(canvas => canvas.right <= result.viewports.pdfMobile.viewport + 1),
    result.viewports.pdfMobile);
  await student.getByRole('button', { name: '打开导航' }).click();
  await student.locator('aside.mobile-open').waitFor({ state: 'visible' });
  await capture(student, '22-mobile-navigation');
  check('mobile navigation opens as a drawer without widening the page',
    await student.locator('aside.mobile-open').isVisible() &&
    (await student.evaluate(() => document.documentElement.scrollWidth)) <= 390);
  await student.locator('.mobile-nav-close').click();
  await student.waitForFunction(() => !document.querySelector('aside')?.classList.contains('mobile-open'));
  await openPdfTool('查看本页文本');
  const pdfBodyText = await student.locator('body').innerText();
  check('PDF.js exposes selectable page text and honors the disabled original-file download setting',
    pdfBodyText.includes('SmartCourse PDF.js Preview Check') &&
    await student.getByRole('link', { name: /^(查看|打开)原文件$/ }).count() === 0,
    { hasExpectedText: pdfBodyText.includes('SmartCourse PDF.js Preview Check') });
  await closePdf.click();
  await openPdfTool('全文搜索');
  const pdfSearch=student.getByRole('searchbox',{name:'全文搜索',exact:true});
  await pdfSearch.fill('SmartCourse PDF.js Preview Check');
  await student.getByRole('button', { name: '搜索', exact: true }).click();
  await student.locator('.pdf-search-results .text-button').first().waitFor({ state: 'visible', timeout: 10000 });
  const searchResultText = await student.locator('.pdf-search-results').innerText();
  check('PDF.js searches the full document asynchronously and exposes matching pages',
    searchResultText.includes('SmartCourse PDF.js Preview Check') && searchResultText.includes('第 1 页'),
    { searchResultText });
  await pdfSearch.fill('SmartCourse PDF.js Missing Fixture Phrase');
  check('Editing the PDF search input clears results for the previous term',
    await student.locator('.pdf-search-results').count() === 0);
  await student.getByRole('button', { name: '搜索', exact: true }).click();
  await student.locator('.pdf-search-results').getByText('未找到匹配内容。', { exact: true }).waitFor();
  check('PDF.js reports an empty search result without retaining previous matches',
    await student.locator('.pdf-search-results .text-button').count() === 0);
  await pdfSearch.fill('SmartCourse PDF.js Second Page Check');
  await student.getByRole('button', { name: '搜索', exact: true }).click();
  await student.waitForFunction(() => document.querySelector('.pdf-search-results')?.textContent?.includes('第 2 页'));
  const secondPageSearchText = await student.locator('.pdf-search-results').innerText();
  await capture(student, '23-pdf-search');
  check('PDF.js full-document search finds text on page 2',
    secondPageSearchText.includes('SmartCourse PDF.js Second Page Check') && secondPageSearchText.includes('第 2 页'),
    { secondPageSearchText });
  await closePdf.click();
  await student.setViewportSize({ width: 1440, height: 900 });

  await student.getByRole('button', { name: resourceItemName }).click();
  const retryImagePayload = {
    name: 'ui-comment-retry.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP4z8DwHwgbGMA0EAEAPdkHevpJ8dsAAAAASUVORK5CYII=', 'base64')
  };
  const discussionPicker = student.locator('.comment-compose input[type="file"]');
  const chooseDiscussionAttachments = async payload => {
    await student.waitForFunction(() => {
      const input = document.querySelector('.comment-compose input[type="file"]');
      return input instanceof HTMLInputElement && !input.disabled;
    });
    await discussionPicker.setInputFiles(payload);
  };
  let releaseInterruptedUpload;
  const interruptedUploadGate = new Promise(resolve => { releaseInterruptedUpload = resolve; });
  let interruptNextImageUpload = true;
  const interruptImageUpload = async route => {
    const request = route.request();
    if (interruptNextImageUpload && request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/assets') {
      interruptNextImageUpload = false;
      await interruptedUploadGate;
      await route.abort('connectionreset');
      return;
    }
    await route.continue();
  };
  await student.route(/\/api\/v1\/assets(?:\?.*)?$/, interruptImageUpload);
  const retryPendingImage = student.locator('.pending-image').filter({ hasText: retryImagePayload.name });
  expectingStudentUploadConnectionReset = true;
  try {
    await chooseDiscussionAttachments(retryImagePayload);
    await retryPendingImage.waitFor({ state: 'visible' });
    await retryPendingImage.locator('progress').waitFor({ state: 'visible' });
    check('discussion image upload exposes progress while the request is pending',
      await retryPendingImage.locator('progress').isVisible());
    releaseInterruptedUpload();
    await retryPendingImage.getByRole('button', { name: '重试' }).waitFor({ state: 'visible', timeout: 30000 });
    await student.waitForTimeout(100);
    check('discussion image upload exposes retry after a connection failure',
      (await retryPendingImage.innerText()).includes('上传连接中断，请重试'));
  } finally {
    releaseInterruptedUpload();
    expectingStudentUploadConnectionReset = false;
    await student.unroute(/\/api\/v1\/assets(?:\?.*)?$/, interruptImageUpload);
  }
  const retryUploadResponsePromise = student.waitForResponse(response =>
    response.request().method() === 'POST' &&
    new URL(response.url()).pathname === '/api/v1/assets' &&
    response.ok()
  );
  await retryPendingImage.getByRole('button', { name: '重试' }).click();
  const retryUploadResponse = await retryUploadResponsePromise;
  const retryUploadPayload = await retryUploadResponse.json();
  await retryPendingImage.waitFor({ state: 'detached' });
  const retriedReadyImage = student.locator('img[alt="待发布图片"]');
  await retriedReadyImage.waitFor({ state: 'visible' });
  check('discussion image retry succeeds after the connection is restored',
    retryUploadResponse.status() === 200 &&
    retryUploadPayload.media_type === 'image/avif' &&
    retryUploadPayload.state === 'ready',
    { status: retryUploadResponse.status(), retryUploadPayload });
  await student.getByRole('button', { name: '移除附件' }).last().click();
  await retriedReadyImage.waitFor({ state: 'detached' });

  const removedPayload = {...retryImagePayload, name: 'ui-comment-removed.png'};
  let allowRemovedResponse, removedUploaded, removedFinished;
  const removedGate = new Promise(resolve => { allowRemovedResponse = resolve; });
  const removedReady = new Promise(resolve => { removedUploaded = resolve; });
  const removedDone = new Promise(resolve => { removedFinished = resolve; });
  const delayRemovedUpload = async route => {
    if (route.request().method() !== 'POST') return route.continue();
    try {
      const response = await route.fetch();
      removedUploaded();
      await removedGate;
      await route.fulfill({ response }).catch(() => {});
    } finally { removedFinished(); }
  };
  await student.route(/\/api\/v1\/assets(?:\?.*)?$/, delayRemovedUpload);
  try {
    await chooseDiscussionAttachments(removedPayload);
    const removedPending = student.locator('.pending-image').filter({ hasText: removedPayload.name });
    await removedPending.waitFor({ state: 'visible' });
    await Promise.race([removedReady, removedDone, student.waitForTimeout(30000).then(() => { throw new Error('Attachment upload did not reach the server'); })]);
    await removedPending.getByRole('button', { name: '移除'+removedPayload.name }).click();
    allowRemovedResponse();
    await removedDone;
    await removedPending.waitFor({ state: 'detached' });
    await student.waitForTimeout(300);
    check('removing an in-flight attachment prevents its late upload response from restoring it',
      await student.locator('img[alt="待发布图片"]').count() === 0);
  } finally {
    allowRemovedResponse();
    await student.unroute(/\/api\/v1\/assets(?:\?.*)?$/, delayRemovedUpload);
  }

  const pngPayloads = [
    { name: 'ui-comment-alpha.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP4z8DwHwgbGMA0EAEAPdkHevpJ8dsAAAAASUVORK5CYII=', 'base64') },
    { name: 'ui-comment-beta.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAE0lEQVR4nGNgAIL/DP8bgCQEAAA43gl4M/k1dwAAAABJRU5ErkJggg==', 'base64') }
  ];
  const imageUploads = [];
  const imageResponseListener = async response => {
    try {
      if (response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/assets' && response.ok()) {
        const payload = await response.json();
        if (payload?.media_type === 'image/avif') imageUploads.push(payload);
      }
    } catch {}
  };
  student.on('response', imageResponseListener);
  await chooseDiscussionAttachments(pngPayloads);
  await student.waitForFunction(() => document.querySelectorAll('img[alt="待发布图片"]').length === 2);
  for (let attempt = 0; attempt < 50 && imageUploads.length < 2; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  student.off('response', imageResponseListener);
  check('two PNG comment attachments are converted to ready AVIF assets',
    imageUploads.length === 2 && imageUploads.every(asset =>
      asset.media_type === 'image/avif' && asset.state === 'ready' &&
      asset.metadata?.width === 2 && asset.metadata?.height === 2
    ),
    imageUploads);

  await student.getByLabel('讨论内容').fill(resourceComment);
  const resourceCommentPromise = student.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/classes/${result.ids.classId}/comments`);
  await student.getByRole('button', { name: '发布讨论' }).click();
  const resourceCommentResponse = await resourceCommentPromise;
  await student.waitForFunction(text => document.body.innerText.includes(text), resourceComment);
  const resourceCommentArticle = student.locator('article.comment').filter({ hasText: resourceComment });
  const resourceCommentImages = resourceCommentArticle.locator('.image-preview');
  await resourceCommentImages.first().waitFor({ state: 'visible' });
  await capture(student, '24-discussion-images');
  check('joined student can post a resource discussion with two image attachments',
    resourceCommentResponse.status() === 200 && await resourceCommentImages.count() === 2,
    { status: resourceCommentResponse.status(), imageCount: await resourceCommentImages.count(), itemId: result.ids.resourceItemId });
  check('discussion composer exposes an optional image quality preference',
    await student.getByRole('checkbox', { name: '优先保留画质' }).count() === 1);
  const editedResourceComment = resourceComment + ' Edited by the author.';
  await resourceCommentArticle.getByRole('button', { name: '编辑' }).click();
  await resourceCommentArticle.getByLabel('编辑评论内容').fill(editedResourceComment);
  const editCommentPromise = student.waitForResponse(response => response.request().method() === 'PATCH' && /\/api\/v1\/classes\/[^/]+\/comments\/[^/]+$/.test(new URL(response.url()).pathname));
  await resourceCommentArticle.getByRole('button', { name: '保存修改' }).click();
  const editCommentResponse = await editCommentPromise;
  await student.waitForFunction(text => document.body.innerText.includes(text), editedResourceComment);
  check('comment author can edit a discussion item while retaining its attachments',
    editCommentResponse.status() === 200 && await resourceCommentArticle.locator('.image-preview').count() === 2,
    { status: editCommentResponse.status(), imageCount: await resourceCommentArticle.locator('.image-preview').count() });
  await resourceCommentImages.first().click();
  await student.locator('.image-zoom').waitFor({ state: 'visible' });
  await student.locator('.image-zoom img').evaluate(img => img.decode());
  await capture(student, '25-image-preview');
  check('comment image preview opens a usable enlarged overlay', await student.locator('.image-zoom img').evaluate(img=>{const r=img.getBoundingClientRect();return r.width>=Math.min(240,innerWidth-56)&&r.height>100&&r.width<=innerWidth&&r.height<=innerHeight;}));
  await student.getByRole('button', { name: '关闭图片' }).click();
  await student.locator('.image-zoom').waitFor({ state: 'detached' });
  const deleteCommentPromise = student.waitForResponse(response => response.request().method() === 'PATCH' && /\/api\/v1\/classes\/[^/]+\/comments\/[^/]+$/.test(new URL(response.url()).pathname));
  await resourceCommentArticle.getByRole('button', { name: '删除' }).click();
  const deleteCommentResponse = await deleteCommentPromise;
  const deletedComment = student.locator('article.comment').filter({ hasText: '此评论已删除' }).first();
  await deletedComment.waitFor({ state: 'visible' });
  const restoreCommentPromise = student.waitForResponse(response => response.request().method() === 'PATCH' && /\/api\/v1\/classes\/[^/]+\/comments\/[^/]+$/.test(new URL(response.url()).pathname));
  await deletedComment.getByRole('button', { name: '恢复' }).click();
  const restoreCommentResponse = await restoreCommentPromise;
  await student.waitForFunction(text => document.body.innerText.includes(text), editedResourceComment);
  await capture(student, '26-comment-recycle');
  check('comment author can restore a deleted discussion item from the application recycle state',
    deleteCommentResponse.status() === 200 && restoreCommentResponse.status() === 200,
    { deleteStatus: deleteCommentResponse.status(), restoreStatus: restoreCommentResponse.status() });

  await teacher.goto(origin);
  await teacher.getByRole('button', { name: new RegExp(className) }).click();
  await teacher.getByRole('tab', { name: '课程与资料' }).click();
  await teacher.getByRole('button', { name: new RegExp(`进入课程集|${collectionName}`) }).click();
  await teacher.getByRole('button', { name: lessonName }).click();
  await teacher.waitForFunction(text => document.body.innerText.includes(text), studentComment);
  await teacher.getByRole('button', { name: '回复' }).click();
  await teacher.getByLabel('讨论内容').fill(teacherReply);
  const replyPromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/classes/${result.ids.classId}/comments`);
  await teacher.getByRole('button', { name: '发布讨论' }).click();
  const replyResponse = await replyPromise;
  await teacher.waitForFunction(text => document.body.innerText.includes(text), teacherReply);
  const teacherReplyArticle = teacher.locator('article.comment-reply').filter({ hasText: teacherReply });
  const teacherReplyQuote = await teacherReplyArticle.locator('.comment-quote').innerText();
  check('teacher reply displays the quoted student comment context',
    replyResponse.status() === 200 &&
    teacherReplyQuote.includes(config.users.student.displayName) &&
    teacherReplyQuote.includes(studentComment.slice(0, 80)),
    { status: replyResponse.status(), quote: teacherReplyQuote });
  await teacher.getByRole('button', { name: '← 全部集合' }).click();
  await teacher.getByRole('button', { name: new RegExp(resourceName) }).click();
  await teacher.getByRole('button', { name: resourceItemName }).click();
  await teacher.waitForFunction(text => document.body.innerText.includes(text), editedResourceComment);
  const teacherResourceComment = teacher.locator('article.comment').filter({ hasText: editedResourceComment });
  await capture(teacher, '27-discussion-reply');
  check('teacher can read the joined student resource discussion and both AVIF attachments',
    (await teacher.locator('body').innerText()).includes(editedResourceComment) &&
    await teacherResourceComment.locator('.image-preview').count() === 2,
    { imageCount: await teacherResourceComment.locator('.image-preview').count() });

  await teacher.getByRole('tab', { name: '作业与考试' }).click();
  await teacher.getByRole('button', { name: '创建作业、实验或考试' }).click();
  await teacher.getByLabel('标题').fill(homeworkName);
  await teacher.getByLabel('类型').selectOption('homework');
  const homeworkDefaults = {
    duration: await teacher.getByLabel('单次作答时长（分钟，可留空）').inputValue(),
    attempts: await teacher.getByLabel('最多作答次数').inputValue(),
    singleSession: await teacher.getByLabel('仅限一个登录会话作答').isChecked()
  };
  await capture(teacher, '28-homework-settings');
  check('new homework defaults to deadline-based multi-submit access without a single-session restriction',
    homeworkDefaults.duration === '' && homeworkDefaults.attempts === '100' && !homeworkDefaults.singleSession,
    homeworkDefaults);
  const questionEditors = teacher.locator('.question-editor');
  const firstQuestionEditor = questionEditors.nth(0);
  await firstQuestionEditor.getByLabel('题型').selectOption('open');
  await firstQuestionEditor.getByText('学生提交后，由教师评分。').waitFor({ state: 'visible' });
  await firstQuestionEditor.locator('input[aria-label="题目"]').fill('Explain why explicit types help code review.');
  await firstQuestionEditor.getByLabel('分值').fill('2');
  await teacher.getByRole('button', { name: '添加题目' }).click();
  await questionEditors.nth(1).waitFor({ state: 'visible' });
  const javaQuestionEditor = questionEditors.nth(1);
  await javaQuestionEditor.getByLabel('题型').selectOption('java');
  await javaQuestionEditor.locator('input[aria-label="题目"]').fill('Read an integer and print twice its value.');
  await javaQuestionEditor.getByLabel('分值').fill('5');
  await javaQuestionEditor.locator('summary').filter({hasText:'题目标记'}).click();
  await javaQuestionEditor.getByLabel('知识点（逗号分隔）').fill('Java, standard input');
  await javaQuestionEditor.getByRole('tab',{name:'判题与用例',exact:true}).click();
  await javaQuestionEditor.getByLabel('入口类').fill('Main');
  await javaQuestionEditor.getByLabel('输出比较规则').selectOption('exact');
  check('teacher can configure strict Java output comparison through the UI',
    await javaQuestionEditor.getByLabel('输出比较规则').inputValue() === 'exact');
  await javaQuestionEditor.getByRole('textbox', { name: '标准输入', exact: true }).fill('7');
  await javaQuestionEditor.getByRole('textbox', { name: '预期输出', exact: true }).fill('14');
  await javaQuestionEditor.getByRole('tab',{name:'学生代码与样例',exact:true}).click();
  await javaQuestionEditor.getByRole('button', { name: '添加公开样例' }).click();
  const publicSampleEditor = javaQuestionEditor.locator('fieldset').filter({ hasText: '公开样例 1' });
  await publicSampleEditor.getByLabel('样例输入').fill('8');
  await publicSampleEditor.getByLabel('预期输出').fill('16');
  await javaQuestionEditor.getByRole('tab',{name:'判题与用例',exact:true}).click();
  const dependencyEditor = javaQuestionEditor.locator('[data-source-kind="dependencies"]');
  await dependencyEditor.getByRole('button',{name:'添加依赖源码',exact:true}).click();
  const createDependency = dependencyEditor.getByRole('dialog',{name:'创建 Java 文件',exact:true});
  const dependencyName = createDependency.getByRole('textbox',{name:'新文件名',exact:true});
  await dependencyName.waitFor({state:'visible'});
  check('teacher verifies the suggested dependency filename before creating it',await dependencyName.inputValue()==='TeacherSupport.java');
  await createDependency.getByRole('button',{name:'创建',exact:true}).click();
  await dependencyEditor.getByRole('button',{name:'重命名 TeacherSupport.java',exact:true}).click();
  const renameDependency = dependencyEditor.getByRole('dialog',{name:'重命名 Java 文件',exact:true});
  await renameDependency.getByRole('textbox').fill('TeacherMultiplier.java');
  await renameDependency.getByRole('button',{name:'保存',exact:true}).click();
  const renamedDependency = dependencyEditor.getByRole('button',{name:'TeacherMultiplier.java',exact:true});
  await renamedDependency.waitFor({state:'visible'});
  check('teacher actually renames the dependency file',await renamedDependency.getAttribute('aria-pressed')==='true');
  const teacherCode = dependencyEditor.locator('.shared-code-editor');
  // Diagnostics only on the existing 30-second failure. Do not scroll,
  // retry, click, change selection, or inspect code/content to collect them.
  async function waitDependencyEditor(stage) {
    try {
      await teacherCode.locator('.monaco-editor .view-lines').waitFor({state:'visible',timeout:30000});
    } catch (originalError) {
      if (['127.0.0.1','localhost','::1'].includes(new URL(origin).hostname)) {
        try {
          const state=await javaQuestionEditor.evaluateAll(questions=>questions.map(question=>{
            const dependency=question.querySelector('[data-source-kind="dependencies"]');
            const describe=element=>{
              if(!element)return null;
              const rect=element.getBoundingClientRect(),css=getComputedStyle(element);
              return {x:Math.round(rect.x),y:Math.round(rect.y),w:Math.round(rect.width),h:Math.round(rect.height),
                clientW:element.clientWidth,clientH:element.clientHeight,display:css.display,visibility:css.visibility,
                opacity:css.opacity,hidden:element.hidden,ariaHidden:element.getAttribute('aria-hidden')==='true',
                inViewport:rect.bottom>0&&rect.right>0&&rect.top<innerHeight&&rect.left<innerWidth,
                visible:rect.width>0&&rect.height>0&&css.visibility!=='hidden'&&css.display!=='none'&&element.getClientRects().length>0};
            };
            const buttons=dependency?[...dependency.querySelectorAll('button')]:[];
            const selectedTabs=[...question.querySelectorAll('[role="tab"]')].filter(t=>t.getAttribute('aria-selected')==='true');
            const knownButton=(text)=>buttons.filter(b=>(b.textContent||'').trim()===text);
            const knownFile=knownButton('TeacherMultiplier.java');
            const editButtons=buttons.filter(b=>(b.textContent||'').includes('编辑源码'));
            const editors=dependency?[...dependency.querySelectorAll('.shared-code-editor')]:[];
            return {viewport:{w:innerWidth,h:innerHeight},question:describe(question),
              judgingTabSelected:selectedTabs.some(t=>(t.textContent||'').trim()==='判题与用例'),
              starterTabSelected:selectedTabs.some(t=>(t.textContent||'').trim()==='学生代码与样例'),
              dependency:describe(dependency),knownFilePresent:knownFile.length>0,
              knownFileSelected:knownFile.some(b=>b.getAttribute('aria-pressed')==='true'),
              editButtonPresent:editButtons.length>0,editButtonVisible:editButtons.some(b=>describe(b)?.visible),
              editButtonExpanded:editButtons.some(b=>b.getAttribute('aria-expanded')==='true'),
              rootCount:editors.length,editors:editors.map(root=>({
                geometry:describe(root),active:root.getAttribute('data-code-editor-active')==='true',
                engine:root.getAttribute('data-code-editor-engine')==='monaco'?'monaco':root.getAttribute('data-code-editor-engine')==='codemirror'?'codemirror':'unknown',
                monaco:[...root.querySelectorAll('.monaco-editor')].map(describe),
                viewLines:[...root.querySelectorAll('.monaco-editor .view-lines')].map(describe),
                loadingFallback:[...root.querySelectorAll('.code-loading')].map(describe),
                loadButtonPresent:[...root.querySelectorAll('button')].some(b=>(b.textContent||'').trim()==='加载代码编辑器'),
                alertCount:root.querySelectorAll('[role="alert"]').length,
                busy:root.getAttribute('aria-busy')==='true'
              })),dependencyAlertCount:dependency?.querySelectorAll('[role="alert"]').length??0,
              focusInDependency:!!dependency?.contains(document.activeElement)};
          }));
          console.log('DEPENDENCY_EDITOR_DIAGNOSTIC '+JSON.stringify({stage,errorType:originalError?.name==='TimeoutError'?'TimeoutError':'OtherError',state}));
          await captureDiagnostic(teacher,'dependency-editor-'+stage);
        } catch (diagnosticError) {
          console.log('DEPENDENCY_EDITOR_DIAGNOSTIC_CAPTURE_UNAVAILABLE '+stage+' '+(diagnosticError?.name==='TimeoutError'?'TimeoutError':'OtherError'));
        }
      }
      throw originalError;
    }
  }
  await teacherCode.scrollIntoViewIfNeeded();
  await waitDependencyEditor('after-rename');
  await teacherCode.locator('.monaco-editor .view-lines').click();
  await teacherCode.locator('.monaco-editor textarea.inputarea').focus();
  await teacher.keyboard.press('Control+A');
  await teacher.keyboard.insertText('public class TeacherMultiplier { public static int twice(int value) { return value * 2; } }');
  await teacher.waitForFunction(()=>document.querySelector('[data-source-kind="dependencies"] .view-lines')?.textContent?.includes('TeacherMultiplier'),null,{timeout:10000});
  await javaQuestionEditor.getByRole('tab',{name:'学生代码与样例',exact:true}).click();
  const starterEditor=javaQuestionEditor.locator('[data-source-kind="starter_files"]');
  await starterEditor.getByRole('button',{name:'添加初始源码',exact:true}).click();
  const createStarter = starterEditor.getByRole('dialog',{name:'创建 Java 文件',exact:true});
  const starterName = createStarter.getByRole('textbox',{name:'新文件名',exact:true});
  await starterName.waitFor({state:'visible'});
  check('teacher verifies the suggested starter filename before creating it',await starterName.inputValue()==='Main.java');
  await createStarter.getByRole('button',{name:'创建',exact:true}).click();
  await starterEditor.locator('.shared-code-editor').scrollIntoViewIfNeeded();
  await starterEditor.locator('.monaco-editor').waitFor({state:'visible',timeout:30000});
  check('teacher uses a single common Java editor for starter and dependency files',await javaQuestionEditor.locator('.monaco-editor').count()===1);
  await javaQuestionEditor.getByRole('tab',{name:'判题与用例',exact:true}).click();
  await dependencyEditor.getByRole('button',{name:/编辑源码/}).click();
  await teacherCode.scrollIntoViewIfNeeded();
  await waitDependencyEditor('after-switch-back');
  await teacher.waitForFunction(()=>document.querySelector('[data-source-kind="dependencies"] .view-lines')?.textContent?.includes('TeacherMultiplier'),null,{timeout:10000});
  check('teacher dependency source persists when switching source groups',true);
  await teacher.getByLabel('发布给学生').check();
  const homeworkForm = teacher.locator('form').filter({ hasText: '创建作业、实验或考试' }).first();
  await homeworkForm.waitFor({ state: 'visible' });
  const homeworkFormValidity = await homeworkForm.evaluate(form => ({
    valid: form.checkValidity(),
    invalid: Array.from(form.elements)
      .filter(element => typeof element.checkValidity === 'function' && !element.checkValidity())
      .map(element => ({
        tag: element.tagName,
        type: element.type || '',
        name: element.getAttribute('aria-label') || element.getAttribute('name') || '',
        value: element.value || '',
        message: element.validationMessage || ''
      }))
  }));
  await teacher.locator('.question-editor').last().scrollIntoViewIfNeeded();
  await capture(teacher, '29-java-question-editor');
  check('homework editor form is valid before submission', homeworkFormValidity.valid, homeworkFormValidity);
  const homeworkResponsePromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/classes/${result.ids.classId}/assessments`);
  await homeworkForm.evaluate(form => form.requestSubmit());
  const homeworkResponse = await homeworkResponsePromise;
  result.ids.homeworkId = (await homeworkResponse.json()).id;
  check('teacher creates and publishes open-response and Java homework through the UI', homeworkResponse.status() === 200 && Boolean(result.ids.homeworkId), { status: homeworkResponse.status(), homeworkId: result.ids.homeworkId });

  await student.goto(origin);
  await student.getByRole('button', { name: new RegExp(className) }).click();
  await student.getByRole('tab', { name: '作业与考试' }).click();
  await student.waitForFunction(title => document.body.innerText.includes(title), homeworkName);
  await capture(student, '30-assessments-list');
  // Let the real transaction commit, but withhold the first response from Chromium.
  // The 15 s deadline is real elapsed time; the history read must not re-POST.
  async function startAfterLostResponse(assessmentId, name){
    const pathname = `/api/v1/assessments/${assessmentId}/start`;
    const matches = url => url.pathname === pathname;
    let postCount = 0, first;
    const intercept = async route => {
      if (route.request().method() !== 'POST') return route.continue();
      postCount++;
      if (postCount !== 1) return route.continue();
      first = await (await route.fetch({maxRetries:0})).json();
      // The fetch reached the server; deliberately do not fulfill this browser request.
    };
    await student.route(matches, intercept);
    try{
      await student.getByRole('button', {name,exact:true}).click();
      const recover=student.getByRole('button',{name:'继续已开始的作答',exact:true});
      await recover.waitFor({state:'visible',timeout:35000});
      check(`${name}: authoritative history after real timeout, no automatic repeat`,
        postCount === 1 && Boolean(first?.attempt_id),{postCount});
      const retry=student.waitForResponse(response=>response.request().method()==='POST'&&matches(new URL(response.url())));
      await recover.click();
      const response=await retry;
      const value=await response.json();
      check(`${name}: explicit recovery resumes the identical server attempt`,
        response.ok()&&postCount===2&&value.attempt_id===first?.attempt_id&&value.resumed===true,
        {postCount,status:response.status()});
      return value.attempt_id;
    } finally {
      await student.unroute(matches,intercept);
    }
  }
  result.ids.homeworkAttemptId=await startAfterLostResponse(result.ids.homeworkId,'开始或继续作答');
  await student.setViewportSize({ width: 390, height: 844 });
  await student.locator('.java-answer .shared-code-editor').scrollIntoViewIfNeeded();
  await student.locator('.cm-content').waitFor({ state: 'visible' });
  const openAnswer = student.getByLabel('第 1 题答案');
  await openAnswer.fill('Explicit types make intent visible and help a reviewer catch mismatched values.');
  const javaSource = 'import java.util.Scanner;\n\npublic class Main {\n    public static void main(String[] args) {\n        Scanner scanner = new Scanner(System.in);\n        System.out.println(TeacherMultiplier.twice(scanner.nextInt()));\n    }\n}';
  await student.waitForTimeout(300);
  await student.locator('.cm-content').fill(javaSource);
  const studentWorkspace=student.locator('.java-answer .java-file-workspace');
  await studentWorkspace.getByRole('button',{name:'新建',exact:true}).click();
  await studentWorkspace.getByLabel('新文件名').fill('Helper.java');
  await studentWorkspace.getByRole('button',{name:'创建',exact:true}).click();
  await studentWorkspace.locator('.cm-content').fill('class Helper { static int value() { return 2; } }');
  check('student multi-file workspace initializes only the selected editor',await studentWorkspace.locator('.shared-code-editor').count()===1&&await studentWorkspace.locator('.cm-content').count()===1);
  await studentWorkspace.getByRole('button',{name:'Main.java',exact:true}).click();
  await studentWorkspace.locator('.cm-content').waitFor({state:'visible'});
  check('student source remains intact after switching files',(await studentWorkspace.locator('.cm-content').innerText()).includes('TeacherMultiplier.twice'));
  await studentWorkspace.getByRole('button',{name:'Helper.java',exact:true}).click();
  await studentWorkspace.locator('.cm-content').waitFor({state:'visible'});
  check('student second Java file retains its independent content',(await studentWorkspace.locator('.cm-content').innerText()).includes('class Helper'));
  await student.evaluate(()=>{const original=window.confirm;window.confirm=()=>{window.confirm=original;return false;};});
  await studentWorkspace.getByRole('button',{name:'移除Helper.java',exact:true}).click();
  check('canceling source file removal retains both files and code',await studentWorkspace.getByRole('button',{name:'Helper.java',exact:true}).count()===1&&(await studentWorkspace.locator('.cm-content').innerText()).includes('class Helper'));
  await studentWorkspace.getByRole('button',{name:'Main.java',exact:true}).click();
  await studentWorkspace.locator('.cm-content').waitFor({state:'visible'});
  const importPicker=studentWorkspace.locator('input[type="file"]');
  if(await importPicker.count()){
    await student.evaluate(()=>{const original=window.confirm;window.__rejectedJavaImport=false;window.confirm=()=>{window.confirm=original;window.__rejectedJavaImport=true;return false;};});
    await importPicker.setInputFiles({name:'Replacement.java',mimeType:'text/plain',buffer:Buffer.from('class Replacement {}')});
    await student.waitForFunction(()=>window.__rejectedJavaImport===true);
    check('canceling source import retains the existing Java files',await studentWorkspace.getByRole('button',{name:'Helper.java',exact:true}).count()===1&&(await studentWorkspace.locator('.cm-content').innerText()).includes('TeacherMultiplier.twice'));
  }
  const publicSampleText = await student.locator('.public-samples').innerText();
  const attemptProjection = await student.evaluate(async attemptId => {
    const response = await fetch(`/api/v1/attempts/${attemptId}`);
    return response.json();
  }, result.ids.homeworkAttemptId);
  const projectedJavaQuestion = attemptProjection.questions.find(question => question.type === 'java');
  check('student sees configured Java public samples without teacher dependency source',
    publicSampleText.includes('8') && publicSampleText.includes('16') &&
    projectedJavaQuestion.samples?.[0]?.input === '8' &&
    projectedJavaQuestion.samples?.[0]?.expected === '16' &&
    projectedJavaQuestion.exact_output === true && projectedJavaQuestion.starter_files?.[0]?.name === 'Main.java' &&
    !Object.prototype.hasOwnProperty.call(projectedJavaQuestion, 'dependencies'),
    { publicSampleText, projectedJavaQuestion });
  await student.locator('textarea[placeholder="输入公开样例或自己的调试数据"]').fill('7');
  const studentMobile = await student.evaluate(() => ({ viewport: innerWidth, documentWidth: document.documentElement.scrollWidth, codeMirror: Boolean(document.querySelector('.cm-content')) }));
  result.viewports.studentMobile = studentMobile;
  await student.locator('.cm-content').first().scrollIntoViewIfNeeded();
  await capture(student, '31-mobile-java');
  check('student can edit Java source on a mobile viewport', studentMobile.documentWidth <= studentMobile.viewport && studentMobile.codeMirror, studentMobile);
  await student.setViewportSize({ width: 1440, height: 900 });
  await student.waitForFunction(() => Boolean(document.querySelector('.monaco-editor')), null, { timeout: 10000 });
  result.viewports.studentDesktop = await student.evaluate(() => ({ viewport: innerWidth, documentWidth: document.documentElement.scrollWidth, monaco: Boolean(document.querySelector('.monaco-editor')) }));
  await student.locator('.monaco-editor').first().scrollIntoViewIfNeeded();
  await capture(student, '32-desktop-java');
  check('student can load the desktop Java editor without page overflow', result.viewports.studentDesktop.documentWidth <= result.viewports.studentDesktop.viewport && result.viewports.studentDesktop.monaco, result.viewports.studentDesktop);
  await student.setViewportSize({ width: 390, height: 844 });
  await student.waitForFunction(() => Boolean(document.querySelector('.cm-content')));
  check('Java source persists when switching editor layouts', (await student.locator('.cm-content').innerText()).includes('TeacherMultiplier.twice(scanner.nextInt())'));

  await student.getByRole('button', { name: '问 AI' }).click();
  const aiWindow=student.getByRole('dialog',{name:'问 AI'});
  await aiWindow.waitFor();
  check('mobile AI conversation provides modal semantics and prevents background scrolling',await aiWindow.getAttribute('aria-modal')==='true'&&await student.evaluate(()=>document.body.style.overflow==='hidden'));
  await student.getByRole('button',{name:'关闭 AI',exact:true}).press('Escape');
  await aiWindow.waitFor({state:'detached'});
  check('closing the AI conversation restores keyboard focus',await student.getByRole('button',{name:'问 AI',exact:true}).evaluate(el=>el===document.activeElement));
  await student.getByRole('button',{name:'问 AI',exact:true}).click();
  const aiWindowBox = await aiWindow.boundingBox();
  await capture(student, '33-mobile-ai');
  check('AI tutoring uses the mobile full-screen conversation layout',
    Boolean(aiWindowBox) && Math.abs((aiWindowBox?.width||0)-390) <= 2 && (aiWindowBox?.height||0) >= 800,
    aiWindowBox);
  await student.getByRole('button', { name: '附加报错或代码' }).click();
  await student.getByLabel('报错信息').fill('Synthetic compiler error for attached-context verification.');
  const aiCode=student.locator('.ai-code-context .shared-code-editor');
  await aiCode.scrollIntoViewIfNeeded();
  await aiCode.locator('.cm-content').fill('class Main { public static void main(String[] args) {} }');
  await student.getByLabel('向 AI 提问').fill('Please give a hint for how to start the current Java homework without providing the full solution.');
  const aiRequestPromise = student.waitForRequest(request => request.method() === 'POST' && /\/api\/v1\/assistant\/conversations\/[^/]+\/messages\/stream$/.test(new URL(request.url()).pathname));
  const aiMessagePromise = student.waitForResponse(response => response.request().method() === 'POST' && /\/api\/v1\/assistant\/conversations\/[^/]+\/messages\/stream$/.test(new URL(response.url()).pathname));
  await student.getByLabel('发送问题').click();
  const aiRequest = await aiRequestPromise;
  const aiMessageResponse = await aiMessagePromise;
  const aiPayload = aiRequest.postDataJSON();
  check('AI tutoring request carries learner-provided error and own-code context',
    aiPayload?.context?.error?.includes('Synthetic compiler error') && aiPayload?.context?.code?.includes('class Main'),
    aiPayload?.context);
  await student.waitForFunction(title => {
    const messages=[...document.querySelectorAll('.ai-message.assistant')];
    const latest=messages[messages.length-1];
    return Boolean(latest?.textContent?.includes('逐步检查') && latest?.textContent?.includes(title));
  }, homeworkName, { timeout: 15000 });
  const aiAssistantMessage = student.locator('.ai-message.assistant').last();
  const aiAssistantText = await aiAssistantMessage.innerText();
  const aiContentType = await aiMessageResponse.headerValue('content-type');
  await capture(student, '34-ai-reply');
  check('homework AI reply streams only the approved answer and current assessment citation',
    aiMessageResponse.status() === 200 &&
    String(aiContentType||'').startsWith('text/event-stream') &&
    aiAssistantText.includes('逐步检查') &&
    aiAssistantText.includes(homeworkName),
    { status: aiMessageResponse.status(), contentType: aiContentType, text: aiAssistantText });
  await student.getByRole('button', { name: '关闭 AI' }).click();
  for (let cycle = 0; cycle < 2; cycle++) {
    await student.getByRole('button', { name: '问 AI' }).click();
    await student.locator('.ai-window[aria-label="问 AI"]').waitFor({ state: 'visible' });
    await student.getByRole('button', { name: '关闭 AI' }).click();
    await student.locator('.ai-window[aria-label="问 AI"]').waitFor({ state: 'detached' });
  }
  check('AI panel can be reopened and closed repeatedly without leaving a stale panel',
    await student.locator('.ai-window[aria-label="问 AI"]').count() === 0,
    { cycles: 3 });
  await student.getByRole('button', { name: '保存答案' }).click();
  await student.waitForFunction(() => document.body.innerText.includes('已自动保存'));

  const answerPath = `/api/v1/attempts/${result.ids.homeworkAttemptId}/answers`;
  const submitPath = `/api/v1/attempts/${result.ids.homeworkAttemptId}/submit`;
  const lostSaveAnswer='Answer committed before connection reset.';
  const recoveredAnswer='Answer edited after connection reset.';
  let lostSaveCommitted=false;
  const loseSaveResponse=async route=>{if(route.request().method()!=='PATCH'||lostSaveCommitted){await route.continue();return;}const response=await route.fetch();if(!response.ok()){await route.fulfill({response});return;}lostSaveCommitted=true;await route.abort('connectionreset');};
  expectingAnswerRecovery=true;
  await student.route('**'+answerPath,loseSaveResponse);
  try{
    await openAnswer.fill(lostSaveAnswer);
    await student.getByRole('button',{name:'保存答案',exact:true}).click();
    await student.getByText('答案尚未保存，请重试',{exact:true}).waitFor();
    const recoveryStatus=student.locator('.attempt-status').getByRole('status');
    check('answer recovery has one visible save status',await student.getByText('答案尚未保存，请重试',{exact:true}).count()===1&&await recoveryStatus.innerText()==='答案尚未保存，请重试');
    await openAnswer.fill(recoveredAnswer);
    await student.getByRole('button',{name:'保存答案',exact:true}).click();
    await student.waitForFunction(()=>document.querySelector('.attempt-status')?.textContent.includes('已自动保存'));
    const restored=await student.evaluate(async id=>(await(await fetch('/api/v1/attempts/'+id)).json()),result.ids.homeworkAttemptId);
    check('lost response recovery saves the later answer without replacing it',lostSaveCommitted&&restored.answers[attemptProjection.questions.find(q=>q.type==='open').id]===recoveredAnswer&&await openAnswer.inputValue()===recoveredAnswer);
  }finally{await student.unroute('**'+answerPath,loseSaveResponse);expectingAnswerRecovery=false;}

  const saveBodies = [];
  let firstSaveStarted, secondSaveStarted, releaseFirstSave, releaseSecondSave;
  const firstStarted = new Promise(resolve => { firstSaveStarted = resolve; });
  const secondStarted = new Promise(resolve => { secondSaveStarted = resolve; });
  const firstGate = new Promise(resolve => { releaseFirstSave = resolve; });
  const secondGate = new Promise(resolve => { releaseSecondSave = resolve; });
  let submitRequests = 0;
  const observeSubmit = req => { if (req.method() === 'POST' && new URL(req.url()).pathname === submitPath) submitRequests++; };
  const pendingSaveRoutes = new Set();
  const holdSaves = route => {
    const work = (async () => {
      if (route.request().method() === 'PATCH') {
        saveBodies.push(route.request().postDataJSON());
        if (saveBodies.length === 1) { firstSaveStarted(); await firstGate; }
        else if (saveBodies.length === 2) { secondSaveStarted(); await secondGate; }
      }
      await route.continue();
    })();
    pendingSaveRoutes.add(work);
    return work.finally(() => pendingSaveRoutes.delete(work));
  };
  await student.route('**'+answerPath, holdSaves);
  student.on('request', observeSubmit);
  const finalOpenAnswer = 'Explicit types make intent visible and help a reviewer catch mismatched values. The latest answer must be retained.';
  await openAnswer.fill('An intermediate answer while the first save is in progress.');
  await student.getByRole('button', { name: '保存答案' }).click();
  await firstStarted;
  await student.getByRole('tab',{name:'课程与资料',exact:true}).click();
  await student.locator('.attempt-status').getByRole('status').filter({hasText:'正在保存答案，保存完成后可切换页面。'}).waitFor();
  check('classroom navigation retains the current attempt while answer saving is in progress',
    await openAnswer.isVisible()&&await student.getByRole('tab',{name:'作业与考试',exact:true}).getAttribute('aria-selected')==='true');
  await openAnswer.fill(finalOpenAnswer);
  await student.getByRole('button', { name: '保存答案' }).click();
  const submissionPromise = student.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/attempts/${result.ids.homeworkAttemptId}/submit`);
  const judgeStreamPromise = student.waitForResponse(response => response.request().method() === 'GET' &&
    new URL(response.url()).pathname.startsWith(`/api/v1/attempts/${result.ids.homeworkAttemptId}/jobs/`) &&
    new URL(response.url()).pathname.endsWith('/events'));
  try {
    await student.getByRole('button', { name: '提交作答' }).click();
    await student.getByRole('dialog',{name:'提交本次作答'}).getByRole('button',{name:'确认提交'}).click();
    releaseFirstSave();
    await secondStarted;
    await student.waitForTimeout(250);
    check('submission waits for all pending answer writes',
      submitRequests === 0 && saveBodies.length === 2 &&
      saveBodies[1].version === saveBodies[0].version + 1 &&
      saveBodies[1].answers[attemptProjection.questions.find(q => q.type === 'open').id] === finalOpenAnswer,
      { submitRequests, versions: saveBodies.map(body => body.version) });
  } finally {
    releaseFirstSave();releaseSecondSave();
    await Promise.all([...pendingSaveRoutes]);
    await student.unroute('**'+answerPath, holdSaves);
    student.off('request', observeSubmit);
  }
  const submissionResponse = await submissionPromise;
  await student.waitForFunction(() => document.body.innerText.includes('作答已提交'));
  const submittedAttempt = await student.evaluate(async attemptId =>
    (await (await fetch(`/api/v1/attempts/${attemptId}`)).json()), result.ids.homeworkAttemptId);
  check('the last answer survives overlapping save and submit actions',
    submittedAttempt.answers[attemptProjection.questions.find(q => q.type === 'open').id] === finalOpenAnswer);
  check('student autosaves and submits open-response plus Java answers', submissionResponse.status() === 200, { status: submissionResponse.status(), attemptId: result.ids.homeworkAttemptId });
  const submittedJobs = (await submissionResponse.json()).jobs;
  const judgeStream = await judgeStreamPromise;
  const judgeStatus = student.locator('.judge-task').getByRole('status');
  await student.waitForFunction(() => Array.from(document.querySelectorAll('.judge-task [role="status"]')).some(element =>
    /自动判题：(排队中|执行中|已完成|执行失败)/.test(element.textContent || '')));
  await capture(student, '35-submitted-judging');
  check('student follows formal judging through authorized SSE without teacher controls',
    Array.isArray(submittedJobs) && submittedJobs.some(job => judgeStream.url().includes('/jobs/' + job.job_id + '/events')) &&
    judgeStream.ok() && (judgeStream.headers()['content-type'] || '').includes('text/event-stream') &&
    (await student.locator('.judge-task').getByRole('button', { name: /重试判题|取消判题任务/ }).count()) === 0,
    { streamStatus: judgeStream.status(), taskStatus: await judgeStatus.first().textContent() });

  await teacher.goto(origin);
  await teacher.getByRole('button', { name: new RegExp(className) }).click();
  await teacher.getByRole('tab', { name: '作业与考试' }).click();
  await teacher.waitForFunction(title => document.body.innerText.includes(title), homeworkName);
  await teacher.getByRole('button', { name: '作答与安全模式' }).click();
  await teacher.getByRole('button', { name: '查看作答' }).click();
  await teacher.waitForFunction(() => document.body.innerText.includes('Java stdin task') || document.body.innerText.includes('Read an integer and print twice its value.'));
  const qualityReviewToggle = teacher.getByRole('button', { name: '代码质量审阅' });
  await qualityReviewToggle.click();
  const qualityPanel = teacher.locator('.quality-review');
  await teacher.waitForFunction(() => document.querySelector('.quality-review')?.textContent?.includes('服务器上限 3 次'));
  const qualityRounds = qualityPanel.getByLabel('审阅轮次');
  const qualityBudget = qualityPanel.getByLabel('单任务模型调用额度');
  await capture(teacher, '36-quality-review-settings');
  check('quality review UI obeys the server model-call cap',
    await qualityRounds.locator('option[value="5"]').isDisabled() &&
    await qualityBudget.getAttribute('max') === '3' &&
    Number(await qualityBudget.inputValue()) <= 3,
    {
      fiveRoundsDisabled: await qualityRounds.locator('option[value="5"]').isDisabled(),
      maxCalls: await qualityBudget.inputValue(),
      maxAttribute: await qualityBudget.getAttribute('max')
    });
  await teacher.getByRole('button', { name: '收起代码质量审阅' }).click();
  const scoreFields = teacher.getByLabel('评分');
  const feedbackFields = teacher.getByLabel('评语');
  await scoreFields.nth(0).fill('2');
  await feedbackFields.nth(0).fill('Clear explanation; full credit.');
  await scoreFields.nth(1).fill('5');
  await feedbackFields.nth(1).fill('Correct input handling and output transformation.');
  await teacher.waitForTimeout(150);
  const firstVisibleScore = await scoreFields.nth(0).inputValue();
  const secondVisibleScore = await scoreFields.nth(1).inputValue();
  const secondVisibleComment = await feedbackFields.nth(1).inputValue();
  await capture(teacher, '37-manual-grading');
  check('both manual grade forms retain their edited values before saving', firstVisibleScore === '2' && secondVisibleScore === '5' && secondVisibleComment === 'Correct input handling and output transformation.', { firstVisibleScore, secondVisibleScore, secondVisibleComment });
  await teacher.evaluate(()=>{const confirm=window.confirm;window.confirm=()=>{window.confirm=confirm;return false;};});
  await teacher.getByRole('button',{name:'返回列表',exact:true}).click();
  check('canceling navigation preserves unsaved grading changes',await scoreFields.nth(1).inputValue()==='5'&&await feedbackFields.nth(1).inputValue()==='Correct input handling and output transformation.');
  const gradingPath = '/api/v1/attempts/' + result.ids.homeworkAttemptId;
  const gradingRoute = url => url.pathname === gradingPath || url.pathname === gradingPath + '/grade';
  let gradeOneWrites = 0, rejectGradeRead = false;
  const gradingHandler = async route => {
    const req = route.request();
    if (req.method() === 'POST' && new URL(req.url()).pathname === gradingPath + '/grade') {
      gradeOneWrites++;
      const response = await route.fetch();
      if (response.ok()) rejectGradeRead = true;
      return route.fulfill({response});
    }
    if (req.method() === 'GET' && new URL(req.url()).pathname === gradingPath && rejectGradeRead) {
      expectedGradeReadFailures.set(req.url(), (expectedGradeReadFailures.get(req.url()) || 0) + 1);
      return route.fulfill({status:503,json:{error:'评分读取暂时不可用'}});
    }
    return route.continue();
  };
  await teacher.route(gradingRoute, gradingHandler);
  let gradeOne;
  try {
    const gradeOnePromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === gradingPath + '/grade');
    await teacher.getByRole('button', { name: '保存本题评分' }).nth(0).click();
    gradeOne = await gradeOnePromise;
    const firstGradeForm = teacher.locator('.manual-grade').nth(0);
    await firstGradeForm.getByRole('alert').filter({hasText:'评分已保存，但未能刷新评分结果'}).waitFor();
    check('a committed manual grade retains its submitted score during a read failure', await scoreFields.nth(0).inputValue() === '2' && await scoreFields.nth(0).isDisabled() && await firstGradeForm.getByRole('button',{name:'保存本题评分'}).count() === 0);
    rejectGradeRead = false;
    await firstGradeForm.getByRole('button',{name:'重新读取评分'}).click();
    await teacher.waitForFunction(() => document.body.innerText.includes('评分已保存。'), null, { timeout: 10000 });
    check('retrying the grade read does not repeat the grading write', gradeOneWrites === 1);
  } finally { await teacher.unroute(gradingRoute, gradingHandler); }
  const gradeOnePayload = JSON.parse(gradeOne.request().postData() || '{}');
  const secondScoreAfterFirstSave = await scoreFields.nth(1).inputValue();
  const secondCommentAfterFirstSave = await feedbackFields.nth(1).inputValue();
  check('saving question one preserves the unsaved question two edits', secondScoreAfterFirstSave === '5' && secondCommentAfterFirstSave === 'Correct input handling and output transformation.', { secondScoreAfterFirstSave, secondCommentAfterFirstSave });
  const gradeTwoPromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/attempts/${result.ids.homeworkAttemptId}/grade`);
  await teacher.getByRole('button', { name: '保存本题评分' }).nth(1).click();
  const gradeTwo = await gradeTwoPromise;
  const gradeTwoPayload = JSON.parse(gradeTwo.request().postData() || '{}');
  result.gradeSubmissions = [
    { visibleScore: firstVisibleScore, payload: gradeOnePayload },
    { visibleScore: secondVisibleScore, payload: gradeTwoPayload, retainedScoreAfterFirstSave: secondScoreAfterFirstSave, retainedCommentAfterFirstSave: secondCommentAfterFirstSave }
  ];
  const firstGrade = Object.values(gradeOnePayload.grades || {})[0] || {};
  const secondGrade = Object.values(gradeTwoPayload.grades || {})[0] || {};
  await teacher.waitForFunction(() => document.body.innerText.includes('总分：7'), null, { timeout: 10000 });
  check('teacher grades the open response and Java answer through the UI',
    gradeOne.status() === 200 && gradeTwo.status() === 200 &&
    firstVisibleScore === '2' && secondVisibleScore === '5' &&
    firstGrade.score === 2 && secondGrade.score === 5 &&
    secondScoreAfterFirstSave === '5',
    { firstStatus: gradeOne.status(), secondStatus: gradeTwo.status(), firstVisibleScore, secondVisibleScore, firstPayload: gradeOnePayload, secondPayload: gradeTwoPayload, secondScoreAfterFirstSave });
  await teacher.getByRole('button', { name: '刷新评分' }).click();
  await teacher.waitForFunction(() => document.body.innerText.includes('总分：7'), null, { timeout: 10000 });
  await capture(teacher, '38-grade-result');
  check('refreshing the grading page retains the total score of seven', (await teacher.locator('body').innerText()).includes('总分：7'));

  await teacher.goto(origin);
  await teacher.getByRole('button', { name: new RegExp(className) }).click();
  await teacher.getByRole('tab', { name: '作业与考试' }).click();
  await teacher.getByRole('button', { name: '创建作业、实验或考试' }).click();
  await teacher.getByLabel('标题').fill(labName);
  await teacher.getByLabel('类型').selectOption('lab');
  const labQuestionEditor = teacher.locator('.question-editor').first();
  await labQuestionEditor.getByLabel('题型').selectOption('open');
  await labQuestionEditor.locator('input[aria-label="题目"]').fill('Describe one debugging observation from this laboratory exercise.');
  await labQuestionEditor.getByLabel('分值').fill('1');
  await teacher.getByLabel('发布给学生').check();
  const labForm = teacher.locator('form').filter({ hasText: '创建作业、实验或考试' }).first();
  const labResponsePromise = teacher.waitForResponse(response =>
    response.request().method() === 'POST' &&
    new URL(response.url()).pathname === `/api/v1/classes/${result.ids.classId}/assessments`
  );
  await labForm.evaluate(form => form.requestSubmit());
  const labResponse = await labResponsePromise;
  result.ids.labId = (await labResponse.json()).id;
  await capture(teacher, '39-lab-assessment');
  check('teacher creates and publishes a laboratory assessment through the UI',
    labResponse.status() === 200 && Boolean(result.ids.labId),
    { status: labResponse.status(), labId: result.ids.labId });

  await student.goto(origin);
  await student.getByRole('button', { name: new RegExp(className) }).click();
  await student.getByRole('tab', { name: '作业与考试' }).click();
  await student.waitForFunction(title => document.body.innerText.includes(title), labName);
  const labPanel = student.locator('.panel').filter({ hasText: labName });
  const labStartPromise = student.waitForResponse(response =>
    response.request().method() === 'POST' &&
    new URL(response.url()).pathname === `/api/v1/assessments/${result.ids.labId}/start`
  );
  await labPanel.getByRole('button', { name: '开始或继续作答' }).click();
  const labStartResponse = await labStartPromise;
  result.ids.labAttemptId = (await labStartResponse.json()).attempt_id;
  await student.getByRole('button', { name: '问 AI' }).click();
  const labAiRegion = student.locator('.ai-window[aria-label="问 AI"]');
  await labAiRegion.waitFor({ state: 'visible' });
  await capture(student, '40-lab-attempt');
  check('laboratory attempt exposes the AI tutoring entry',
    (await labAiRegion.innerText()).includes('当前作业或实验辅导'));
  await student.getByLabel('向 AI 提问').fill('Give a conceptual debugging hint for this laboratory without providing a submit-ready answer.');
  const labConversationPromise = student.waitForRequest(request =>
    request.method() === 'POST' &&
    new URL(request.url()).pathname === '/api/v1/assistant/conversations'
  );
  const labStreamPromise = student.waitForResponse(response =>
    response.request().method() === 'POST' &&
    /\/api\/v1\/assistant\/conversations\/[^/]+\/messages\/stream$/.test(new URL(response.url()).pathname)
  );
  await student.getByLabel('发送问题').click();
  const labConversationRequest = await labConversationPromise;
  const labConversationPayload = labConversationRequest.postDataJSON();
  const labStreamResponse = await labStreamPromise;
  await student.waitForFunction(title => {
    const messages = [...document.querySelectorAll('.ai-message.assistant')];
    return Boolean(messages[messages.length - 1]?.textContent?.includes(title));
  }, labName, { timeout: 15000 });
  check('laboratory AI conversation is bound to the current laboratory assessment',
    labConversationPayload?.assessment_id === result.ids.labId &&
    labStreamResponse.status() === 200 &&
    (await labAiRegion.innerText()).includes(labName),
    { payload: labConversationPayload, status: labStreamResponse.status() });
  await labAiRegion.getByLabel('向 AI 提问').fill('Unsent laboratory question');
  await student.getByRole('button', { name: '关闭 AI' }).click();
  await student.evaluate(()=>{const confirm=window.confirm;window.confirm=()=>{window.confirm=confirm;return false;};});
  await student.getByRole('button', { name: '返回列表' }).click();
  await student.getByRole('button', { name: '问 AI' }).click();
  check('canceling navigation from a laboratory attempt retains the AI draft',await labAiRegion.getByLabel('向 AI 提问').inputValue()==='Unsent laboratory question');
  await labAiRegion.getByLabel('向 AI 提问').clear();
  await student.getByRole('button', { name: '关闭 AI' }).click();
  await student.getByRole('button', { name: '返回列表' }).click();
  await student.waitForFunction(title => document.body.innerText.includes(title), labName);

  await teacher.goto(origin);
  await teacher.getByRole('button', { name: new RegExp(className) }).click();
  await teacher.getByRole('tab', { name: '作业与考试' }).click();
  await teacher.getByRole('button', { name: '创建作业、实验或考试' }).click();
  await teacher.getByLabel('标题').fill(examName);
  await teacher.getByLabel('类型').selectOption('exam');
  const examDefaults = {
    duration: await teacher.getByLabel('作答时长（分钟）').inputValue(),
    attempts: await teacher.getByLabel('最多作答次数').inputValue(),
    singleSession: await teacher.getByLabel('仅限一个登录会话作答').isChecked(),
    clipboard: await teacher.getByLabel('禁用复制粘贴').isChecked(),
    fullscreen: await teacher.getByLabel('要求全屏作答').isChecked(),
    browser: await teacher.getByLabel('限制浏览器操作及教学空间访问').isChecked()
  };
  check('switching to exam applies the one-attempt timed single-session defaults',
    examDefaults.duration === '60' && examDefaults.attempts === '1' && examDefaults.singleSession &&
    examDefaults.clipboard && examDefaults.fullscreen && examDefaults.browser,
    examDefaults);
  await teacher.getByLabel('作答时长（分钟）').fill('30');
  await teacher.getByLabel('最多作答次数').fill('1');
  const examTimes = await teacher.evaluate(() => {
    const fmt = value => {
      const p = n => String(n).padStart(2, '0');
      return `${value.getFullYear()}-${p(value.getMonth() + 1)}-${p(value.getDate())}T${p(value.getHours())}:${p(value.getMinutes())}`;
    };
    const now = new Date();
    return { opens: fmt(new Date(now.getTime() - 5 * 60 * 1000)), closes: fmt(new Date(now.getTime() + 2 * 60 * 60 * 1000)) };
  });
  await teacher.getByLabel('开放时间').fill(examTimes.opens);
  await teacher.getByLabel('截止时间').fill(examTimes.closes);
  await teacher.getByLabel('题目', { exact: true }).fill('Which value is an integer?');
  await teacher.getByLabel('分值').fill('1');
  await teacher.getByLabel('选项 A').fill('42');
  await teacher.getByLabel('选项 B').fill('4.' + '2'.repeat(240));
  await teacher.getByLabel('A 正确答案').check();
  await teacher.getByLabel('仅限一个登录会话作答').check();
  await teacher.getByLabel('禁用复制粘贴').check();
  await teacher.getByLabel('要求全屏作答').check();
  await teacher.getByLabel('发布给学生').check();
  const examForm = teacher.locator('form').filter({ hasText: '创建作业、实验或考试' }).first();
  await examForm.waitFor({ state: 'visible' });
  const examFormValidity = await examForm.evaluate(form => ({
    valid: form.checkValidity(),
    invalid: Array.from(form.elements)
      .filter(element => typeof element.checkValidity === 'function' && !element.checkValidity())
      .map(element => ({
        tag: element.tagName,
        type: element.type || '',
        name: element.getAttribute('aria-label') || element.getAttribute('name') || '',
        value: element.value || '',
        message: element.validationMessage || ''
      }))
  }));
  await capture(teacher, '41-exam-editor');
  check('exam editor form is valid before submission', examFormValidity.valid, examFormValidity);
  const examResponsePromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/classes/${result.ids.classId}/assessments`);
  await examForm.evaluate(form => form.requestSubmit());
  const examResponse = await examResponsePromise;
  result.ids.examId = (await examResponse.json()).id;
  check('teacher creates and publishes a fullscreen exam through the UI', examResponse.status() === 200 && Boolean(result.ids.examId), { status: examResponse.status(), examId: result.ids.examId });

  await teacher.locator('.panel').filter({ hasText: examName }).getByRole('button', { name: '作答与安全模式' }).click();
  const startAt = await teacher.evaluate(() => {
    const d = new Date(Date.now() - 5 * 60 * 1000);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  });
  const endAt = await teacher.evaluate(() => {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  });
  await teacher.getByLabel('开始时间').fill(startAt);
  await teacher.getByLabel('统一结束时间').fill(endAt);
  const rosterInput=teacher.getByLabel('读取名单文件',{exact:true});
  const rosterButton=teacher.getByRole('button',{name:'读取名单文件',exact:true});
  check('teacher roster native file accept is unchanged',await rosterInput.getAttribute('accept')==='.txt,.csv,text/plain,text/csv');
  const rosterChooser=teacher.waitForEvent('filechooser');
  await rosterButton.click();
  await (await rosterChooser).setFiles({name:'fixture-roster.txt',mimeType:'text/plain',buffer:Buffer.from(String(config.users.student.studentNo))});
  await teacher.waitForFunction(studentNo=>document.querySelector('textarea[aria-label="安全考试名单导入"]')?.value===String(studentNo),config.users.student.studentNo);
  check('teacher roster selection reads the local text and clears the native selection',await rosterInput.inputValue()==='');
  const beforeRosterViewport=teacher.viewportSize();
  for(const width of [320,390,1440]){
    await teacher.setViewportSize({width,height:width===1440?900:844});
    await rosterButton.scrollIntoViewIfNeeded();
    const box=await rosterButton.boundingBox();
    check('teacher roster picker touch target '+width,Boolean(box&&box.height>=44),box);
    check('teacher roster picker does not overflow '+width,await teacher.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await capture(teacher,'roster-picker-'+width);
  }
  await teacher.setViewportSize(beforeRosterViewport);
  await teacher.getByRole('button', { name: '校验并导入名单' }).click();
  await teacher.waitForFunction(() => document.body.innerText.includes('已选择 1 人'));
  await capture(teacher, '42-secure-roster');
  check('teacher imports and validates the secure-exam roster by student number',
    (await teacher.locator('label.checkbox').filter({ hasText: config.users.student.studentNo }).locator('input[type="checkbox"]').isChecked()),
    { studentNo: config.users.student.studentNo });

  await student.goto(origin);
  await student.getByRole('button', { name: new RegExp(className) }).click();
  const studentSecondTab = await contexts.student.newPage();
  await studentSecondTab.goto(origin);
  await studentSecondTab.waitForFunction(async () => {
    try { return (await (await fetch('/api/v1/me')).json()).user !== undefined; }
    catch { return false; }
  }, null, { timeout: 10000 });
  await studentSecondTab.getByRole('button', { name: new RegExp(className) }).click();
  await studentSecondTab.getByRole('tab', { name: '课程与资料' }).waitFor({ state: 'visible' });
  check('student can keep the same class open in a second authenticated tab before secure-exam activation',
    await studentSecondTab.getByRole('tab', { name: '课程与资料' }).isVisible());

  await student.getByRole('button', { name: '问 AI' }).click();
  await student.locator('.ai-window[aria-label="问 AI"]').waitFor({ state: 'visible' });
  const delayedAssistantMarker = 'DELAY_ASSISTANT_STREAM_2026';
  await student.getByLabel('向 AI 提问').fill(`${delayedAssistantMarker} Explain how to inspect a type mismatch without giving an assignment solution.`);
  await student.evaluate(() => {
    const originalAbort = AbortController.prototype.abort;
    window.__smartcourseAbortCalls = 0;
    AbortController.prototype.abort = function(...args) {
      window.__smartcourseAbortCalls += 1;
      return originalAbort.apply(this, args);
    };
  });
  const delayedAssistantRequestPromise = student.waitForRequest(request =>
    request.method() === 'POST' &&
    /\/api\/v1\/assistant\/conversations\/[^/]+\/messages\/stream$/.test(new URL(request.url()).pathname) &&
    (request.postData() || '').includes(delayedAssistantMarker)
  );
  await student.getByLabel('发送问题').click();
  await delayedAssistantRequestPromise;

  const examDetailPath = `/api/v1/assessments/${result.ids.examId}`;
  const examDetailRequest = url => url.pathname === examDetailPath;
  const stallExamDetail = async route => {
    if(route.request().method()!=='GET')return route.continue();
    // Hold the exact exam metadata read until Chromium times out.
  };
  await studentSecondTab.route(examDetailRequest,stallExamDetail);
  const secureResponsePromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/assessments/${result.ids.examId}/secure`);
  await teacher.getByRole('button', { name: '启用安全考试' }).click();
  const secureResponse = await secureResponsePromise;
  check('teacher enables a time-limited secure roster for the student', secureResponse.status() === 200, { status: secureResponse.status(), participant: config.users.student.username });
  const reloadExam=studentSecondTab.getByRole('button',{name:'重新加载考试',exact:true});
  await reloadExam.waitFor({state:'visible',timeout:35000});
  check('stalled secure entry can recover without entering or leaking questions',
    await studentSecondTab.getByRole('button',{name:'进入考试',exact:true}).count()===0&&
    await studentSecondTab.getByText('Which value is an integer?').count()===0);
  await studentSecondTab.unroute(examDetailRequest,stallExamDetail);
  await reloadExam.click();
  await Promise.all([
    student.waitForFunction(title => document.body.innerText.includes(title) && document.body.innerText.includes('请参加指定考试'), examName, { timeout: 10000 }),
    studentSecondTab.waitForFunction(title => document.body.innerText.includes(title) && document.body.innerText.includes('请参加指定考试'), examName, { timeout: 10000 })
  ]);
  await Promise.all([student,studentSecondTab].map(page=>page.waitForURL(url=>url.pathname==='/'&&!url.search&&!url.hash)));
  check('secure exam activation clears the ordinary workspace route in every authenticated tab',
    [student,studentSecondTab].every(page=>new URL(page.url()).search===''));
  await capture(student, '43-secure-exam-entry');
  check('secure-exam access-mode notification synchronizes all authenticated student tabs without manual refresh',
    (await student.locator('body').innerText()).includes(examName) &&
    (await studentSecondTab.locator('body').innerText()).includes(examName));
  await student.waitForFunction(() => window.__smartcourseAbortCalls > 0, null, { timeout: 5000 });
  const delayedAssistantAbortCalls = await student.evaluate(() => window.__smartcourseAbortCalls);
  check('secure-exam activation aborts an in-progress AI browser request and removes the assistant UI',
    delayedAssistantAbortCalls > 0 &&
    await student.locator('.ai-window[aria-label="问 AI"]').count() === 0,
    { abortCalls: delayedAssistantAbortCalls });

  result.ids.secureAttemptId=await startAfterLostResponse(result.ids.examId,'进入考试');
  await student.getByRole('button', { name: '进入全屏' }).waitFor({ state: 'visible' });
  if (await student.evaluate(() => Boolean(navigator.locks))) {
    await studentSecondTab.getByRole('button', { name: '进入考试' }).click();
    await studentSecondTab.getByText('暂时无法进入作答', { exact: true }).waitFor({ state: 'visible' });
    check('a duplicate browser tab cannot display or edit the same active examination',
      await studentSecondTab.getByText('Which value is an integer?').count() === 0 &&
      await studentSecondTab.getByRole('button', { name: '提交作答' }).count() === 0);
    await capture(studentSecondTab, '43b-duplicate-exam-tab');
  }
  await studentSecondTab.close();
  await student.bringToFront();
  const fullscreenEventPromise = student.waitForResponse(response =>
    response.request().method() === 'POST' &&
    new URL(response.url()).pathname === `/api/v1/attempts/${result.ids.secureAttemptId}/events` &&
    (response.request().postData() || '').includes('"fullscreen_enter"')
  );
  await student.getByRole('button', { name: '进入全屏' }).click();
  await student.waitForFunction(() => document.fullscreenElement !== null && document.body.innerText.includes('Which value is an integer?'));
  const fullscreenEventResponse = await fullscreenEventPromise;
  const fullscreen = await student.evaluate(() => document.fullscreenElement !== null);
  const longOption = student.locator('.answer-option').nth(1);
  check('long choice text wraps inside its answer label', await longOption.evaluate(label => {
    const bounds = label.getBoundingClientRect();
    return label.querySelector('span').getBoundingClientRect().right <= bounds.right;
  }));
  await capture(student, '44-exam-attempt');
  check('student is restricted to the authorized exam and enters fullscreen with an event record',
    fullscreen && fullscreenEventResponse.status() === 200 && (await student.locator('body').innerText()).includes(examName),
    { fullscreen, eventStatus: fullscreenEventResponse.status() });
  const pasteEventPromise = student.waitForResponse(response =>
    response.request().method() === 'POST' &&
    new URL(response.url()).pathname === `/api/v1/attempts/${result.ids.secureAttemptId}/events` &&
    (response.request().postData() || '').includes('"paste_blocked"')
  );
  const pastePrevented = await student.evaluate(() => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    document.dispatchEvent(event);
    return event.defaultPrevented;
  });
  const pasteEventResponse = await pasteEventPromise;
  check('exam copy-paste control blocks paste and records the behavior event',
    pastePrevented && pasteEventResponse.status() === 200,
    { pastePrevented, eventStatus: pasteEventResponse.status() });
  const shortcutEventPromise = student.waitForResponse(response =>
    response.request().method() === 'POST' &&
    new URL(response.url()).pathname === `/api/v1/attempts/${result.ids.secureAttemptId}/events` &&
    (response.request().postData() || '').includes('"shortcut_blocked"')
  );
  const browserGuards = await student.evaluate(() => {
    const blocked = event => { document.dispatchEvent(event); return event.defaultPrevented; };
    return {
      developerTools: blocked(new KeyboardEvent('keydown', {key:'F12',bubbles:true,cancelable:true})),
      viewSource: blocked(new KeyboardEvent('keydown', {key:'u',ctrlKey:true,bubbles:true,cancelable:true})),
      contextMenu: blocked(new Event('contextmenu',{bubbles:true,cancelable:true})),
      copy: blocked(new Event('copy',{bubbles:true,cancelable:true})),
      drop: blocked(new Event('drop',{bubbles:true,cancelable:true})),
      normalTyping: !blocked(new KeyboardEvent('keydown',{key:'a',bubbles:true,cancelable:true})),
      printProtected: document.documentElement.classList.contains('exam-print-protected')
    };
  });
  const shortcutEventResponse = await shortcutEventPromise;
  check('exam blocks browser shortcuts, context menu, copying and dragging without blocking normal typing',
    Object.values(browserGuards).every(Boolean) && shortcutEventResponse.status() === 200, browserGuards);
  const reconnectEventPromise = student.waitForResponse(response =>
    response.request().method() === 'POST' &&
    new URL(response.url()).pathname === `/api/v1/attempts/${result.ids.secureAttemptId}/events` &&
    (response.request().postData() || '').includes('"reconnected"')
  );
  await student.evaluate(() => {
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
  });
  const reconnectEventResponse = await reconnectEventPromise;
  check('exam reconnect after an offline period is recorded automatically',
    reconnectEventResponse.status() === 200,
    { eventStatus: reconnectEventResponse.status() });
  const examRadios = student.locator('input[type="radio"]');
  await examRadios.nth(0).check();
  const secureAnswerPromise = student.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `/api/v1/attempts/${result.ids.secureAttemptId}/answers`);
  await student.getByRole('button', { name: '保存答案' }).click();
  const secureAnswerResponse = await secureAnswerPromise;
  const submitSecurePromise = student.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/attempts/${result.ids.secureAttemptId}/submit`);
  await student.getByRole('button', { name: '提交作答' }).click();
    await student.getByRole('dialog',{name:'提交本次作答'}).getByRole('button',{name:'确认提交'}).click();
  const secureSubmit = await submitSecurePromise;
  await student.waitForFunction(() => document.body.innerText.includes('请等待考试结束或教师通知'));
  await capture(student, '45-exam-submitted');
  check('browser operation guards are removed after the attempt is submitted',
    await student.evaluate(() => !document.documentElement.classList.contains('exam-print-protected')));
  check('student saves and submits the secure exam while remaining locked', secureSubmit.status() === 200 && secureAnswerResponse?.status() === 200, { saveStatus: secureAnswerResponse?.status(), submitStatus: secureSubmit.status(), secureAttemptId: result.ids.secureAttemptId });

  await teacher.goto(origin);
  await teacher.getByRole('button', { name: new RegExp(className) }).click();
  await teacher.getByRole('tab', { name: '作业与考试' }).click();
  await teacher.locator('.panel').filter({ hasText: examName }).getByRole('button', { name: '作答与安全模式' }).click();
  const unlockPromise = teacher.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/assessments/${result.ids.examId}/secure`);
  await teacher.getByRole('button', { name: '解除安全考试' }).click();
  const unlockResponse = await unlockPromise;
  await teacher.waitForFunction(() => document.body.innerText.includes('已解除'), null, { timeout: 10000 });
  check('teacher releases the secure exam through the UI', unlockResponse.status() === 200 && (await teacher.locator('body').innerText()).includes('已解除'), { status: unlockResponse.status() });
  const restoredClass = student.getByRole('button', { name: new RegExp(className) });
  await restoredClass.waitFor({ state: 'visible', timeout: 10000 });
  check('student automatically returns to ordinary classroom access after secure-exam release',
    await student.getByRole('heading', { name: '我的教学班', exact: true }).isVisible() && await restoredClass.isVisible() && new URL(student.url()).search==='');
  const secureHistoryTable = teacher.getByRole('table', { name: '安全考试操作历史' });
  await secureHistoryTable.waitFor({ state: 'visible' });
  const secureHistoryText = await secureHistoryTable.innerText();
  await capture(teacher, '46-secure-history');
  check('secure-exam operation history shows enable and release actions with the acting teacher',
    secureHistoryText.includes('启用安全考试') &&
    secureHistoryText.includes('解除安全考试') &&
    secureHistoryText.includes(config.users.teacher.displayName),
    { secureHistoryText });

  await teacher.goto(origin);
  await teacher.getByRole('button', { name: new RegExp(className) }).click();
  const statisticsTab = teacher.getByRole('tab', { name: '学习与成绩统计', exact: true });
  await statisticsTab.click();
  await teacher.getByRole('tab', { name: '学习与成绩统计', exact: true, selected: true }).waitFor({ state: 'visible' });
  const statisticsFilters = teacher.locator('#statistics-filter-fields');
  await statisticsFilters.waitFor({ state: 'visible' });
  await statisticsFilters.locator('label').filter({ hasText: /^集合/ }).locator('select').selectOption(result.ids.collectionId);
  await teacher.locator('label').filter({ hasText: /^课程/ }).locator('select').selectOption(result.ids.itemId);
  await teacher.locator('label').filter({ hasText: /^学生/ }).locator('select').selectOption({ label: `${config.users.student.displayName} ${config.users.student.studentNo}` });
  const learningDates = await teacher.evaluate(() => {
    const format = value => {
      const d = new Date(value);
      const pad = part => String(part).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
    };
    return { from: format(Date.now()-86400000), until: format(Date.now()+86400000) };
  });
  await teacher.getByLabel('学习活动开始日期').fill(learningDates.from);
  const filteredLearningPromise = teacher.waitForResponse(response => {
    if(response.request().method()!=='GET')return false;
    const url=new URL(response.url());
    return url.pathname===`/api/v1/classes/${result.ids.classId}/statistics` &&
      url.searchParams.get('collection_id')===result.ids.collectionId &&
      url.searchParams.get('item_id')===result.ids.itemId &&
      url.searchParams.get('student_id')!==null &&
      url.searchParams.has('from') && url.searchParams.has('until');
  });
  await teacher.getByLabel('学习活动结束日期').fill(learningDates.until);
  const filteredLearningResponse = await filteredLearningPromise;
  const filteredLearningPayload = await filteredLearningResponse.json();
  await capture(teacher, '47-learning-statistics');
  check('teacher filters learning statistics by collection course student and time through the UI',
    filteredLearningResponse.status()===200 &&
    filteredLearningPayload.summary===true && filteredLearningPayload.courses.length===1 &&
    filteredLearningPayload.courses[0].id===result.ids.itemId && filteredLearningPayload.students.length===1,
    { status: filteredLearningResponse.status(), courses: filteredLearningPayload.courses });
  await teacher.getByRole('tab', { name: '作业、实验与考试统计' }).click();
  await teacher.waitForFunction(() => document.querySelectorAll('canvas').length >= 4);
  const statsText = await teacher.locator('body').innerText();
  const chartCount = await teacher.locator('canvas').count();
  await capture(teacher, '48-exam-statistics');
  check('teacher sees graded homework, secure exam, and statistics charts', statsText.includes(homeworkName) && statsText.includes(examName) && statsText.includes('7 / 7') && chartCount >= 4, { chartCount });
  const statisticsCanvases = await teacher.locator('canvas').elementHandles();
  await teacher.setViewportSize({ width: 390, height: 844 });
  await teacher.waitForTimeout(350);
  check('statistics charts reuse their canvases when the viewport changes', (await Promise.all(statisticsCanvases.map(canvas => canvas.evaluate(element => element.isConnected)))).every(Boolean));
  result.viewports.teacherMobile = await teacher.evaluate(() => ({ viewport: innerWidth, documentWidth: document.documentElement.scrollWidth, chartCount: document.querySelectorAll('canvas').length }));
  for(const width of [320,390]){
    await teacher.setViewportSize({width,height:844});
    const summary=teacher.locator('.statistics-summary');
    await summary.waitFor();
    check('statistics metric cards align at '+width+'px',await summary.evaluate(el=>{
      const bounds=el.getBoundingClientRect(),cards=[...el.children],rects=cards.map(card=>card.getBoundingClientRect());
      return getComputedStyle(el).display==='grid'&&cards.length===5&&
        rects.every(r=>r.left>=bounds.left&&r.right<=bounds.right+1)&&
        cards.every(card=>card.scrollWidth<=card.clientWidth+1)&&
        rects.every((r,i)=>rects.slice(i+1).every(s=>Math.abs(r.top-s.top)<=1?Math.abs(r.bottom-s.bottom)<=1&&r.right<=s.left+1:r.bottom<=s.top+1));
    }));
  }
  await capture(teacher, '49-mobile-statistics');
  check('assessment statistics fit a mobile viewport', result.viewports.teacherMobile.documentWidth <= result.viewports.teacherMobile.viewport, result.viewports.teacherMobile);
  await teacher.setViewportSize({ width: 1440, height: 900 });
  result.viewports.teacherDesktop = await teacher.evaluate(() => ({ viewport: innerWidth, documentWidth: document.documentElement.scrollWidth }));
  check('assessment statistics fit a desktop viewport', result.viewports.teacherDesktop.documentWidth <= result.viewports.teacherDesktop.viewport, result.viewports.teacherDesktop);
  const assessmentCsvPromise = teacher.waitForEvent('download');
  await teacher.getByRole('button', { name: '导出 CSV', exact: true }).click();
  const assessmentCsvDownload = await assessmentCsvPromise;
  const assessmentCsvStream = await assessmentCsvDownload.createReadStream();
  let assessmentCsv = '';
  if (assessmentCsvStream) {
    for await (const chunk of assessmentCsvStream) assessmentCsv += chunk.toString('utf8');
  }
  result.exports = {
    assessmentCsv: {
      name: assessmentCsvDownload.suggestedFilename(),
      bytes: Buffer.byteLength(assessmentCsv),
    },
  };
  check('assessment CSV contains the generated homework, secure exam, and student',
    assessmentCsvDownload.suggestedFilename() === '作答统计.csv' &&
    assessmentCsv.includes(homeworkName) && assessmentCsv.includes(examName) &&
    assessmentCsv.includes(config.users.student.displayName),
    result.exports.assessmentCsv);

  await teacher.getByRole('tab', { name: 'AI 教师工作台', exact: true }).click();
  await teacher.getByLabel('生成标题').fill('UI Teaching Draft '+suffix);
  await teacher.getByLabel('生成要求').fill('Java introduction, include learning objectives');
  await teacher.getByRole('button', {name:'生成教学草稿',exact:true}).click();
  await teacher.getByLabel('草稿正文').waitFor({state:'visible'});
  await teacher.getByLabel('草稿正文').fill('## Teacher reviewed lesson');
  await teacher.getByRole('button',{name:'保存草稿',exact:true}).click();
  await teacher.getByText('草稿已保存。',{exact:true}).waitFor({state:'visible'});
  await teacher.getByRole('button',{name:'预览内容',exact:true}).click();
  await teacher.locator('.workspace-preview h2').filter({hasText:'Teacher reviewed lesson'}).waitFor();
  await capture(teacher,'53a-markdown-preview');
  await teacher.getByRole('button',{name:'返回编辑',exact:true}).click();
  const draftDownload=teacher.waitForEvent('download');
  await teacher.getByRole('button',{name:'导出 Markdown',exact:true}).click();
  check('teacher workbench generates, edits, saves and exports a lesson',(await draftDownload).suggestedFilename().endsWith('.md'));
  await teacher.getByLabel('草稿正文').fill('## Unsaved change');
  teacher.once('dialog',dialog=>dialog.dismiss());
  await teacher.getByRole('tab',{name:'建设指标',exact:true}).click();
  check('switching classroom tabs preserves unsaved teaching draft when cancelled',await teacher.getByLabel('草稿正文').inputValue()==='## Unsaved change');
  await teacher.getByLabel('草稿正文').fill('## Teacher reviewed lesson');
  await teacher.getByLabel('目标集合').selectOption(result.ids.collectionId);
  await teacher.getByLabel('章节或目录').fill('AI lesson');
  await teacher.getByLabel('我已审核内容及答案，确认应用此草稿。').check();
  await teacher.getByRole('button',{name:'创建课程资源',exact:true}).click();
  await teacher.getByText(/已创建课程资源/).waitFor();
  const appliedLesson=await teacher.evaluate(async ({id,title})=>{const r=await fetch('/api/v1/collections/'+id+'/items');const d=await r.json();return d.items.some(item=>item.title===title&&item.body_markdown==='## Teacher reviewed lesson');},{id:result.ids.collectionId,title:'UI Teaching Draft '+suffix});
  check('reviewed lesson is applied to the actual collection',appliedLesson);
  await capture(teacher,'53-teacher-workbench');
  await teacher.getByRole('button',{name:/题库生成/}).click();
  await teacher.getByLabel('生成标题').fill('UI AI question '+suffix);
  await teacher.getByRole('button',{name:'生成教学草稿',exact:true}).click();
  const questionDraft=teacher.locator('.teaching-draft-editor .question-editor').first();
  await questionDraft.getByLabel('题目',{exact:true}).fill('UI AI generated question '+suffix);
  check('AI question editor excludes unsupported Java and attachment tools',await questionDraft.locator('option[value="java"]').count()===0&&await questionDraft.getByText('题目图片与附件',{exact:true}).count()===0);
  await teacher.getByRole('button',{name:'保存草稿',exact:true}).click();
  await teacher.getByText('草稿已保存。',{exact:true}).waitFor();
  await capture(teacher,'53b-question-draft');
  await teacher.getByLabel('我已审核内容及答案，确认应用此草稿。').check();
  await teacher.getByRole('button',{name:'导入本班题库',exact:true}).click();
  await teacher.getByText('题目已导入本教学班题库。',{exact:true}).waitFor();
  const imported=await teacher.evaluate(async ({id,prompt})=>{const r=await fetch('/api/v1/classes/'+id+'/questions');return (await r.json()).items.some(row=>row.spec.prompt===prompt);},{id:result.ids.classId,prompt:'UI AI generated question '+suffix});
  check('AI question is saved and imported to the actual question bank',imported);
  await teacher.getByRole('button',{name:/课件生成/}).click();
  await teacher.getByLabel('生成标题').fill('UI slide '+suffix);
  await teacher.getByRole('button',{name:'生成教学草稿',exact:true}).click();
  await teacher.getByLabel('草稿标题').waitFor();
  await teacher.waitForFunction(()=>document.querySelector('input[maxlength="200"]')!==null&&Array.from(document.querySelectorAll('input')).some(el=>el.value.startsWith('UI slide')));
  await teacher.getByRole('button',{name:'导出演示课件',exact:true}).waitFor();
  const slideDownload=teacher.waitForEvent('download');
  await teacher.getByRole('button',{name:'导出演示课件',exact:true}).click();
  check('slide presentation can be exported',(await slideDownload).suggestedFilename().endsWith('.html'));
  await teacher.getByRole('button',{name:/教学活动设计/}).click();
  await teacher.getByLabel('生成标题').fill('UI activity '+suffix);
  await teacher.getByRole('button',{name:'生成教学草稿',exact:true}).click();
  await teacher.getByText('已生成草稿，请检查内容、修改并保存。',{exact:true}).waitFor();
  await teacher.getByRole('button',{name:/学情分析报告/}).click();
  await teacher.getByLabel('生成标题').fill('UI report '+suffix);
  await teacher.getByRole('button',{name:'生成教学草稿',exact:true}).click();
  await teacher.getByText('报告原始汇总数据',{exact:true}).waitFor();
  check('AI report exposes aggregate input and cannot be published as learning material',await teacher.getByRole('button',{name:'创建课程资源',exact:true}).count()===0);
  await capture(teacher,'53c-report-draft');
  await teacher.getByRole('tab',{name:'建设指标',exact:true}).click();
  await teacher.getByText('建设情况总览',{exact:true}).waitFor();
  await teacher.getByLabel('课程学分').fill('2');
  await teacher.getByRole('button',{name:'保存建设标准',exact:true}).click();
  await teacher.getByText('建设标准已保存。',{exact:true}).waitFor({state:'visible'});
  await teacher.getByRole('tab',{name:'建设记录',exact:true}).click();
  await teacher.getByRole('button',{name:'添加建设记录',exact:true}).click();
  await teacher.getByLabel('名称',{exact:true}).fill('Java UI knowledge');
  await teacher.getByLabel('学习路径位置').fill('Week 1');
  check('construction draft prevents competing record mutations and refresh',await teacher.getByRole('button',{name:'添加建设记录',exact:true}).isDisabled()&&await teacher.getByRole('button',{name:'从题库标签导入知识点',exact:true}).isDisabled()&&await teacher.getByRole('button',{name:'刷新统计',exact:true}).isDisabled());
  await teacher.getByRole('button',{name:'保存建设记录',exact:true}).click();
  await teacher.getByText('建设记录已保存。',{exact:true}).waitFor({state:'visible'});
  check('teacher registers course credits and a knowledge point',await teacher.getByText('Java UI knowledge',{exact:true}).isVisible());
  await capture(teacher,'54-construction-records');
  await teacher.getByRole('tab',{name:'建设情况',exact:true}).click();
  await teacher.getByLabel('指标状态').selectOption('all');
  await teacher.getByRole('heading',{name:'建设情况总览'}).scrollIntoViewIfNeeded();
  await capture(teacher,'54b-construction-metrics');
  await teacher.setViewportSize({width:390,height:844});
  await teacher.waitForTimeout(300);
  check('construction metrics fit mobile viewport',await teacher.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  check('construction metrics are paginated and responsive',await teacher.locator('.metric-item').count()<=8&&await teacher.locator('.metric-grid').evaluate(e=>getComputedStyle(e).gridTemplateColumns.split(' ').length===2));
  const nextMetric=teacher.getByRole('button',{name:'下一页指标'});
  if(await nextMetric.isEnabled()){
    const firstMetric=await teacher.locator('.metric-item strong').first().innerText();
    await nextMetric.click();
    check('construction metric pagination changes the displayed metrics',(await teacher.locator('.metric-item strong').first().innerText())!==firstMetric);
    await teacher.getByRole('button',{name:'上一页指标'}).click();
  }
  await teacher.getByLabel('统计来源').selectOption('automatic');
  check('construction metrics source filter works',await teacher.locator('.metric-item').count()>0&&await teacher.locator('.metric-item').evaluateAll(items=>items.every(e=>e.textContent.includes('平台统计'))));
  await teacher.getByLabel('统计来源').selectOption('all');
  await capture(teacher,'55-mobile-construction');
  await teacher.getByRole('tab',{name:'AI 教师工作台',exact:true}).click();
  await teacher.getByLabel('生成标题').waitFor({state:'visible'});
  check('teacher workbench fits mobile viewport',await teacher.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const teachingRail=teacher.getByRole('tablist',{name:'教学班功能',exact:true});
  const teachingTabs=teachingRail.getByRole('tab');
  for(const button of await teachingTabs.all()){
    await button.scrollIntoViewIfNeeded();
    check('classroom tab is reachable at mobile width: '+await button.innerText(),await button.evaluate(e=>{const r=e.getBoundingClientRect(),rail=e.closest('[role=tablist]').getBoundingClientRect();return r.left>=rail.left-1&&r.right<=rail.right+1&&rail.left>=0&&rail.right<=innerWidth+1&&document.documentElement.scrollWidth<=innerWidth+1;}));
  }
  await teachingRail.getByRole('tab',{selected:true}).scrollIntoViewIfNeeded();
  check('teaching tool selection uses a compact two-column mobile grid',await teacher.locator('.teaching-tool-grid').evaluate(e=>getComputedStyle(e).gridTemplateColumns.split(' ').length===2));
  await capture(teacher,'56-mobile-teacher-workbench');
  await teacher.setViewportSize({width:1440,height:900});
  await admin.goto(origin);
  await admin.getByRole('button', { name: '系统管理' }).click();
  await admin.getByRole('heading',{name:'系统运行概览',exact:true}).waitFor({state:'visible'});
  await capture(admin,'57-admin-overview');
  await admin.getByRole('tab', { name: 'AI 服务', exact: true }).click();
  await admin.getByLabel('兼容接口地址').fill('http://127.0.0.1:18315/v1');
  await admin.getByLabel('模型名称').fill('ui-administrator-model');
  const uiAiSecret = 'ui-server-only-ai-secret-2026';
  await admin.locator('label').filter({ hasText: /^API 密钥/ }).locator('input[type="password"]').fill(uiAiSecret);
  await admin.getByLabel('请求超时（秒）').fill('41');
  await admin.getByLabel('每名学生每分钟助教问题数').fill('8');
  await admin.getByLabel('单次代码审阅模型调用上限').fill('11');
  const aiSettingsPromise = admin.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === '/api/v1/admin/ai-settings');
  await admin.getByRole('button', { name: '保存 AI 配置' }).click();
  const aiSettingsResponse = await aiSettingsPromise;
  const aiSettingsPayload = await aiSettingsResponse.json();
  check('administrator configures server-side AI settings without receiving the API key',
    aiSettingsResponse.status() === 200 &&
    aiSettingsPayload.model === 'ui-administrator-model' &&
    aiSettingsPayload.api_key_configured === true &&
    aiSettingsPayload.timeout_seconds === 41 &&
    aiSettingsPayload.assistant_rate_limit_per_minute === 8 &&
    aiSettingsPayload.quality_max_calls_per_job === 11 &&
    !JSON.stringify(aiSettingsPayload).includes(uiAiSecret),
    { status: aiSettingsResponse.status(), payload: aiSettingsPayload });
  await capture(admin, '50-ai-settings');
  await admin.getByRole('button',{name:'测试已保存的 AI 配置',exact:true}).click();
  await admin.getByText(/模型连接成功/).waitFor({state:'visible'});
  check('administrator tests the configured AI service',true);
  const qualityCapAfterAdminUpdate = await admin.evaluate(async attemptId => {
    const response = await fetch(`/api/v1/attempts/${attemptId}/quality`);
    return { status: response.status, body: await response.json() };
  }, result.ids.homeworkAttemptId);
  check('administrator review quota applies immediately to the code review API',
    qualityCapAfterAdminUpdate.status === 200 && qualityCapAfterAdminUpdate.body.max_calls_cap === 11,
    qualityCapAfterAdminUpdate);
  await admin.getByRole('tab', { name: '用户与角色', exact: true }).click();
  const selfRole = admin.getByLabel('系统管理员的角色');
  await selfRole.waitFor();
  const teacherRole = admin.getByLabel(`${config.users.teacher.displayName}的角色`);
  const selfRoleDisabled = await selfRole.isDisabled();
  await teacher.close();
  const promotePromise = admin.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/admin/users');
  await teacherRole.selectOption('admin');
  await admin.getByLabel('输入目标账号以确认',{exact:true}).fill(config.users.teacher.username);
  await admin.getByRole('button',{name:'确认角色变更',exact:true}).click();
  const promoteResponse = await promotePromise;
  const teacherSessionResponse = await contexts.teacher.request.get(new URL('/api/v1/me', origin).href);
  check('promoting the teacher invalidates the previous session', teacherSessionResponse.status() === 401, { status: teacherSessionResponse.status() });
  const restorePromise = admin.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/admin/users');
  await teacherRole.selectOption('teacher');
  await admin.getByLabel('输入目标账号以确认',{exact:true}).fill(config.users.teacher.username);
  await admin.getByRole('button',{name:'确认角色变更',exact:true}).click();
  const restoreResponse = await restorePromise;
  const teacherRoleLabel = `${config.users.teacher.displayName}的角色`;
  await admin.waitForFunction(label => {
    const select = Array.from(document.querySelectorAll('select')).find(element => element.getAttribute('aria-label') === label);
    return select instanceof HTMLSelectElement && select.value === 'teacher';
  }, teacherRoleLabel);
  await teacherRole.scrollIntoViewIfNeeded();
  await capture(admin, '51-user-roles');
  check('administrator can promote and restore a synthetic teacher but cannot alter own role',
    selfRoleDisabled && promoteResponse.status() === 200 && restoreResponse.status() === 200 && await teacherRole.inputValue() === 'teacher',
    { selfRoleDisabled, promoteStatus: promoteResponse.status(), restoreStatus: restoreResponse.status(), finalTeacherRole: await teacherRole.inputValue() });
  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.waitForTimeout(300);
  result.viewports.adminMobile = await admin.evaluate(() => ({ viewport: innerWidth, documentWidth: document.documentElement.scrollWidth }));
  await capture(admin, '52-mobile-admin');
  check('administrator role screen fits a mobile viewport', result.viewports.adminMobile.documentWidth <= result.viewports.adminMobile.viewport, result.viewports.adminMobile);

  if(await admin.getByLabel('系统管理页面',{exact:true}).isVisible()){await admin.getByLabel('系统管理页面',{exact:true}).selectOption({label:'教学班管理'});}else{await admin.getByRole('tab',{name:'教学班管理',exact:true}).click();}
  await admin.getByLabel('搜索',{exact:true}).fill(className);
  await admin.getByRole('button',{name:'查询',exact:true}).click();
  await admin.getByText(className,{exact:true}).waitFor({state:'visible'});
  check('mobile administration classroom actions fit without horizontal scrolling',await admin.locator('.admin-records').evaluate(e=>e.scrollWidth<=e.clientWidth+1)&&await admin.getByRole('button',{name:'进入教学班'}).first().evaluate(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1;}));
  await capture(admin,'58-admin-classrooms');
  const classRow=admin.getByRole('row').filter({hasText:className});
  admin.once('dialog',dialog=>dialog.accept());
  await classRow.getByRole('button',{name:'归档',exact:true}).click();
  await classRow.getByRole('button',{name:'恢复',exact:true}).waitFor();
  admin.once('dialog',dialog=>dialog.accept());
  await classRow.getByRole('button',{name:'恢复',exact:true}).click();
  await classRow.getByRole('button',{name:'归档',exact:true}).waitFor();
  check('administrator archives and restores classroom from mobile record card',true);
  if(await admin.getByLabel('系统管理页面',{exact:true}).isVisible()){await admin.getByLabel('系统管理页面',{exact:true}).selectOption({label:'后台任务'});}else{await admin.getByRole('tab',{name:'后台任务',exact:true}).click();}
  await admin.getByRole('heading',{name:'后台任务监控',exact:true}).waitFor({state:'visible'});
  await admin.getByRole('button',{name:'详情',exact:true}).first().click();
  await admin.getByRole('heading',{name:'任务详情',exact:true}).waitFor();
  await capture(admin,'59-admin-jobs');
  await admin.getByRole('button',{name:'关闭详情',exact:true}).click();
  if(await admin.getByLabel('系统管理页面',{exact:true}).isVisible()){await admin.getByLabel('系统管理页面',{exact:true}).selectOption({label:'操作日志'});}else{await admin.getByRole('tab',{name:'操作日志',exact:true}).click();}
  await admin.getByText('修改系统角色',{exact:true}).first().waitFor({state:'visible'});
  check('mobile audit cards preserve timestamps',await admin.locator('.admin-records time').first().evaluate(e=>getComputedStyle(e).whiteSpace==='nowrap'&&e.getBoundingClientRect().width<=innerWidth));
  await capture(admin,'60-admin-audit');
  await admin.setViewportSize({width:1440,height:900});
  await capture(admin,'60b-desktop-admin-audit');
  if(await admin.getByLabel('系统管理页面',{exact:true}).isVisible()){await admin.getByLabel('系统管理页面',{exact:true}).selectOption({label:'后台任务'});}else{await admin.getByRole('tab',{name:'后台任务',exact:true}).click();}
  await admin.getByRole('heading',{name:'后台任务监控',exact:true}).waitFor();
  await capture(admin,'59b-desktop-admin-jobs');
  if(await admin.getByLabel('系统管理页面',{exact:true}).isVisible()){await admin.getByLabel('系统管理页面',{exact:true}).selectOption({label:'教学班管理'});}else{await admin.getByRole('tab',{name:'教学班管理',exact:true}).click();}
  await admin.getByLabel('搜索',{exact:true}).fill(className);
  await admin.getByRole('button',{name:'查询',exact:true}).click();
  await admin.getByText(className,{exact:true}).waitFor({state:'visible'});
  await capture(admin,'58b-desktop-admin-classrooms');
  check('administrator can navigate classrooms, jobs and audit logs',true);
  const expectedAnswerConflict=item=>item.role==='student'&&item.method==='PATCH'&&item.status===409&&item.path===answerPath;
  result.expectedHttpFailures = result.requests.filter(item =>
    (item.role === 'student' && item.status === 403 && item.path === `/api/v1/classes/${result.ids.classId}/comments`)||expectedAnswerConflict(item)
  );
  const permissionConsoleText = 'student: Failed to load resource: the server responded with a status of 403 (Forbidden)';
  let remainingExpectedConsoleErrors = result.expectedHttpFailures.filter(item=>item.status===403).length;
  const unexpectedConsoleErrors = [];
  for (const error of consoleErrors) {
    if (remainingExpectedConsoleErrors > 0 && error === permissionConsoleText) {
      expectedRuntimeErrors.push(error);
      remainingExpectedConsoleErrors -= 1;
    } else {
      unexpectedConsoleErrors.push(error);
    }
  }
  result.expectedRuntimeErrors = expectedRuntimeErrors;
  result.runtimeErrors = [...unexpectedConsoleErrors, ...pageErrors];
  check('three role pages complete without browser runtime errors', result.runtimeErrors.length === 0, { unexpected: result.runtimeErrors, expected: result.expectedRuntimeErrors });
  result.requestsOk = result.requests.filter(item =>
    (item.status < 200 || item.status >= 400) &&
    !(item.role === 'student' && item.status === 403 && item.path === `/api/v1/classes/${result.ids.classId}/comments`)&&!expectedAnswerConflict(item)
  );
  check('all unexpected browser write requests succeed', result.requestsOk.length === 0, { unexpected: result.requestsOk, expected: result.expectedHttpFailures });
  result.passed = result.assertions.every(assertion => assertion.passed);
  if (!result.passed) throw new Error(JSON.stringify(result));
  for (const role of ['teacher', 'student', 'admin']) await contexts[role].close();
  return result;
}
