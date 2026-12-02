async (page) => {
  const result = { origin: 'http://localhost:5174', assertions: [] };
  const check = (name, passed, details = null) => {
    result.assertions.push({ name, passed: Boolean(passed), details });
  };
  const identity = await page.evaluate(async () => {
    const response = await fetch('/api/v1/me');
    return { status: response.status, ...(await response.json()) };
  });
  result.identity = identity.user;
  check('authenticated profile endpoint responds', identity.status === 200 && Boolean(identity.user));
  if (!identity.user) throw new Error(JSON.stringify(result));
  await page.goto('http://localhost:5174/');
  await page.waitForTimeout(350);

  if (identity.user.platform_role === 'teacher') {
    await page.getByRole('button', { name: /UI Final E2E Class/ }).click();
    await page.getByRole('tab', { name: '课程与资料' }).click();
    await page.getByRole('button', { name: /进入课程集/ }).click();
    await page.getByRole('button', { name: 'UI Final E2E Reading 8f9445bf' }).click();
    await page.waitForFunction(() => document.body.innerText.includes('Try comparing the same expression'));
    const discussion = await page.locator('body').innerText();
    check('teacher sees student discussion and teacher reply', discussion.includes('In this reading, I think explicit types') && discussion.includes('Try comparing the same expression'));

    await page.goto('http://localhost:5174/');
    await page.getByRole('button', { name: /UI Final E2E Class/ }).click();
    await page.getByRole('tab', { name: '学习与成绩统计' }).click();
    await page.getByRole('tab', { name: '作业与考试统计' }).click();
    await page.waitForFunction(() => document.querySelectorAll('canvas').length >= 4);
    const assessmentStats = await page.locator('body').innerText();
    const chartCount = await page.locator('canvas').count();
    check('teacher sees both graded assessment attempts and 7 of 7 homework score', assessmentStats.includes('UI Final E2E Secure Exam') && assessmentStats.includes('UI Final E2E Homework') && assessmentStats.includes('7 / 7'), { chartCount });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(350);
    const mobile = await page.evaluate(() => ({ viewport: innerWidth, documentWidth: document.documentElement.scrollWidth, canvasCount: document.querySelectorAll('canvas').length }));
    result.mobile = mobile;
    check('teacher assessment statistics fit a mobile viewport', mobile.documentWidth <= mobile.viewport && mobile.canvasCount >= 4, mobile);
    await page.setViewportSize({ width: 1440, height: 900 });
    const desktop = await page.evaluate(() => ({ viewport: innerWidth, documentWidth: document.documentElement.scrollWidth }));
    result.desktop = desktop;
    check('teacher assessment statistics fit a desktop viewport', desktop.documentWidth <= desktop.viewport, desktop);
  } else if (identity.user.platform_role === 'student') {
    await page.getByRole('button', { name: /UI Final E2E Class/ }).click();
    await page.getByRole('tab', { name: '课程与资料' }).click();
    await page.getByRole('button', { name: /进入课程集/ }).click();
    await page.getByRole('button', { name: 'UI Final E2E Reading 8f9445bf' }).click();
    await page.waitForFunction(() => document.body.innerText.includes('Try comparing the same expression'));
    const lesson = await page.locator('body').innerText();
    check('student sees completed reading and both discussion posts', lesson.includes('已完成') && lesson.includes('In this reading, I think explicit types') && lesson.includes('Try comparing the same expression'));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(350);
    const lessonMobile = await page.evaluate(() => ({ viewport: innerWidth, documentWidth: document.documentElement.scrollWidth }));
    result.mobile = lessonMobile;
    check('student lesson and discussion fit a mobile viewport', lessonMobile.documentWidth <= lessonMobile.viewport, lessonMobile);

    await page.getByRole('tab', { name: '作业与考试' }).click();
    await page.waitForFunction(() => document.body.innerText.includes('UI Final E2E Secure Exam') && document.body.innerText.includes('UI Final E2E Homework'));
    const assessmentList = await page.locator('body').innerText();
    check('student sees published homework and secure exam', assessmentList.includes('UI Final E2E Secure Exam') && assessmentList.includes('UI Final E2E Homework'));
    await page.getByRole('button', { name: '我的作答' }).nth(0).click();
    await page.getByRole('button', { name: '查看作答' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: '查看作答' }).click();
    await page.waitForFunction(() => document.body.innerText.includes('作答已提交') && document.body.innerText.includes('Which value is an integer'));
    const secureAttempt = await page.locator('body').innerText();
    const secureAnswer = await page.locator('input[type=radio]').evaluateAll(es => es.some(e => e.checked && e.disabled));
    check('student submitted secure exam answer remains locked after submission', secureAttempt.includes('作答已提交') && secureAnswer);

    await page.goto('http://localhost:5174/');
    await page.getByRole('button', { name: /UI Final E2E Class/ }).click();
    await page.getByRole('tab', { name: '作业与考试' }).click();
    await page.waitForFunction(() => document.body.innerText.includes('UI Final E2E Homework'));
    await page.getByRole('button', { name: '我的作答' }).nth(1).click();
    await page.getByRole('button', { name: '查看作答' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: '查看作答' }).click();
    await page.waitForFunction(() => document.body.innerText.includes('System.out.println(scanner.nextInt() * 2)'));
    const homeworkAttempt = await page.locator('body').innerText();
    check('student homework answer and Java source remain available after grading', homeworkAttempt.includes('作答已提交') && homeworkAttempt.includes('Explain in one sentence') && homeworkAttempt.includes('System.out.println(scanner.nextInt() * 2)'));
  } else if (identity.user.platform_role === 'admin') {
    await page.getByRole('button', { name: /用户与角色/ }).click();
    const selfRole = page.getByLabel('系统管理员的角色');
    const teacherRole = page.getByLabel('Final UI Synthetic Teacher 8f9445bf的角色');
    const values = { selfDisabled: await selfRole.isDisabled(), teacher: await teacherRole.inputValue() };
    result.admin = values;
    check('administrator cannot change own role and synthetic teacher remains teacher', values.selfDisabled && values.teacher === 'teacher', values);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(350);
    const mobile = await page.evaluate(() => ({ viewport: innerWidth, documentWidth: document.documentElement.scrollWidth }));
    result.mobile = mobile;
    check('administrator role management fits a mobile viewport', mobile.documentWidth <= mobile.viewport, mobile);
  } else {
    check('current account uses one of the expected UI roles', false, identity.user.platform_role);
  }

  result.passed = result.assertions.every(assertion => assertion.passed);
  if (!result.passed) throw new Error(JSON.stringify(result));
  return result;
}