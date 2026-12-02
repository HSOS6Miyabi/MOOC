async (page) => {
  const result = { origin: 'http://localhost:5173', assertions: [] };
  const check = (name, passed, details = null) => {
    result.assertions.push({ name, passed: Boolean(passed), details });
    if (!passed) throw new Error(`UI feature check failed: ${name}`);
  };

  await page.goto('http://localhost:5173/');
  if (await page.getByRole('textbox', { name: '管理员密钥' }).count()) {
    await page.getByRole('textbox', { name: '管理员密钥' }).fill('smartcourse-development-admin-token-2026');
    await page.getByRole('button', { name: '进入教学空间' }).click();
  }
  await page.getByRole('button', { name: '我的教学班' }).waitFor({ state: 'visible' });

  await page.getByRole('button', { name: '共享内容库' }).click();
  await page.getByRole('button', { name: /UI Collection Review Shared 20261202/ }).click();
  await page.getByRole('button', { name: '修订历史' }).nth(1).click();
  await page.waitForTimeout(250);
  const historyText = await page.locator('body').innerText();
  const historyOk = historyText.includes('修订 3 · 当前版本') && historyText.includes('修订 2') && historyText.includes('修订 1');
  check('revision history shows revisions 1, 2, and 3', historyOk);
  await page.getByText('修订 1', { exact: true }).click();
  await page.getByRole('button', { name: '在编辑器中恢复此版本' }).click();
  const restoredDraft = await page.getByRole('textbox').nth(2).innerText().catch(async () => await page.getByRole('textbox').nth(2).inputValue().catch(() => ''));
  check('restore action loads revision 1 into the editor', restoredDraft.includes('First revision'));
  await page.getByRole('button', { name: '取消', exact: true }).click();

  await page.getByRole('button', { name: '我的教学班' }).click();
  await page.getByRole('button', { name: /UI Collection Review 20261202/ }).click();
  await page.getByRole('button', { name: /UI Collection Review Shared 20261202/ }).click();
  await page.getByRole('button', { name: '教学班关联设置' }).click();
  const settings = await page.locator('input').evaluateAll(xs => xs.map(x => ({ type: x.type, value: x.value, checked: x.checked })));
  const associationOk = settings.some(x => x.type === 'datetime-local' && x.value === '2026-12-01T09:00') && settings.some(x => x.type === 'number' && x.value === '7') && settings.some(x => x.type === 'checkbox' && !x.checked);
  result.associationSettings = settings;
  check('class collection settings persist after reopening', associationOk, settings);
  await page.getByRole('button', { name: '教学班关联设置' }).click();
  await page.getByRole('button', { name: 'PDF.js Preview Check' }).click();
  await page.waitForFunction(() => document.querySelectorAll('canvas').length > 0);
  await page.setViewportSize({ width: 1440, height: 900 });
  const desktop = await page.evaluate(() => ({ viewport: innerWidth, documentWidth: document.documentElement.scrollWidth, canvases: [...document.querySelectorAll('canvas')].map(c => { const r = c.getBoundingClientRect(); return { bitmapWidth: c.width, bitmapHeight: c.height, cssWidth: r.width, cssHeight: r.height, right: r.right }; }) }));
  check('PDF.js canvas renders on desktop without horizontal page overflow', desktop.canvases.length > 0 && desktop.documentWidth <= desktop.viewport, desktop);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  const mobile = await page.evaluate(() => ({ viewport: innerWidth, documentWidth: document.documentElement.scrollWidth, canvases: [...document.querySelectorAll('canvas')].map(c => { const r = c.getBoundingClientRect(); return { cssWidth: r.width, right: r.right }; }) }));
  check('PDF.js canvas fits mobile width without document overflow', mobile.canvases.length > 0 && mobile.documentWidth <= mobile.viewport && mobile.canvases.every(c => c.right <= mobile.viewport + 1), mobile);
  await page.getByText('查看本页文本').click();
  check('PDF.js exposes selectable page text', (await page.locator('body').innerText()).includes('SmartCourse PDF.js Preview Check'));
  result.pdf = { desktop, mobile };

  await page.getByRole('tab', { name: '学习与成绩统计' }).click();
  await page.waitForFunction(() => document.querySelectorAll('canvas').length >= 2);
  const charts = await page.locator('canvas').count();
  check('statistics page renders both charts', charts >= 2, { charts });
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 CSV' }).click();
  const download = await downloadPromise;
  const csvPath = `C:\\Work-Station\\CppProjects\\SmartCourse\\frontend\\tests\\results\\statistics-ui-feature-${Date.now()}.csv`;
  await download.saveAs(csvPath);
  result.csv = { name: download.suggestedFilename(), path: csvPath, failure: await download.failure() };
  check('statistics CSV downloads successfully', result.csv.name === '学习统计.csv' && result.csv.failure === null, result.csv);

  const consoleErrors = [];
  const pageErrors = [];
  const onConsole = message => { if (message.type() === 'error') consoleErrors.push(message.text()); };
  const onPageError = error => pageErrors.push(error.message);
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  for (let cycle = 0; cycle < 3; cycle++) {
    await page.getByRole('button', { name: '问 AI' }).click();
    await page.getByRole('region', { name: '问 AI' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: '关闭 AI' }).click();
    await page.getByRole('region', { name: '问 AI' }).waitFor({ state: 'hidden' });
  }
  page.off('console', onConsole);
  page.off('pageerror', onPageError);
  result.askAi = { cycles: 3, consoleErrors, pageErrors, panelClosed: await page.getByRole('region', { name: '问 AI' }).count() === 0 };
  check('AskAI opens and closes three times without runtime errors', consoleErrors.length === 0 && pageErrors.length === 0 && result.askAi.panelClosed, result.askAi);

  return result;
}


