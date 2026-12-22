import http from "node:http";

const port = Number(process.argv[2] ?? 18315);
const stats = {
  classifications: 0,
  generations: 0,
  reviews: 0,
  lastGenerationMessages: [],
  lastModel: "",
  lastAuthorization: "",
};

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function jsonResponse(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": body.length,
    "cache-control": "no-store",
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1024 * 1024) {
      throw new Error("request too large");
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function completion(content, reasoning) {
  return {
    id: "chatcmpl-smartcourse-test",
    object: "chat.completion",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content, reasoning_content: reasoning },
        finish_reason: "stop",
      },
    ],
  };
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1:" + port);
  if (request.method === "GET" && url.pathname === "/__health") {
    jsonResponse(response, 200, { status: "ok" });
    return;
  }
  if (request.method === "GET" && url.pathname === "/__stats") {
    jsonResponse(response, 200, stats);
    return;
  }
  if (request.method === "POST" && (url.pathname === "/v1/datasets/1849eff1-451e-4f43-b48f-b22f15f2987a/retrieve" || url.pathname === "/v1/chat-messages")) {
    let body;
    try { body = await readJson(request); } catch { jsonResponse(response, 400, {error:"invalid json"}); return; }
    if (typeof body.query !== "string" || !body.query.trim() || !request.headers.authorization?.startsWith("Bearer fixture-")) {
      jsonResponse(response, 400, {error:"invalid fixture request"}); return;
    }
    if (url.pathname.endsWith("/retrieve")) {
      jsonResponse(response, 200, {records:[{segment:{id:"fixture-segment",position:1,content:"Java 循环学习资料：先理解循环条件。",document:{name:"Dify 教学讲义"}}}]});
    } else {
      if (body.response_mode!=="blocking" || !body.user || body.inputs?.course!=="Java") {
        jsonResponse(response, 400, {error:"invalid chat parameters"}); return;
      }
      jsonResponse(response, 200, {answer:"先检查循环的终止条件。",metadata:{retriever_resources:[{document_name:"Dify 应用讲义",content:"循环终止条件"}]}});
    }
    return;
  }
  if (request.method !== "POST" || url.pathname !== "/v1/chat/completions") {
    jsonResponse(response, 404, { error: "not found" });
    return;
  }

  let body;
  try {
    body = await readJson(request);
  } catch {
    jsonResponse(response, 400, { error: "invalid json" });
    return;
  }

  stats.lastModel = String(body.model ?? "");
  stats.lastAuthorization = String(request.headers.authorization ?? "");
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const systemText = messages
    .filter((message) => message.role === "system")
    .map((message) => String(message.content ?? ""))
    .join("\n");
  let content;

  if (systemText.includes("SmartCourse 教师备课工作台")) {
    content = systemText.includes("生成 JSON 对象") ? JSON.stringify({questions:[{type:"single",prompt:"Java 的基本类型是什么？",options:[{id:"A",text:"int"},{id:"B",text:"String"}],answer:"A",topics:["Java"],explanation:"int 是基本类型。"}]}) : "## 教学目标\n理解 Java 类型。\n## 教学活动\n通过实例练习并评价。";
  } else if (systemText.includes("教学数据分析助手")) {
    const input = JSON.parse(String(messages[1]?.content ?? "{}"));
    const plan = input.candidates.map(c=>({kind:c.kind,choice:"B"}));
    content = JSON.stringify({plan});
    // The browser CI already collects this loopback fixture's log. Leave a
    // bounded receipt of the provider response, never the input or output text.
    response.once("finish", () => {
      const expected = new Set(input.candidates.map(c=>c.kind));
      const actual = new Set(plan.map(p=>p.kind));
      const planShapeValid = plan.length>0 && expected.size===input.candidates.length &&
        actual.size===plan.length && plan.length===input.candidates.length &&
        plan.every(p=>expected.has(p.kind) && typeof p.kind==="string" && (p.choice==="A" || p.choice==="B"));
      process.stdout.write(JSON.stringify({
        event: "insight_fixture_response", status: response.statusCode,
        completion_threshold_100: input.candidates.some(c=>c.kind==="completion" && c.threshold===100),
        plan_shape_valid: planShapeValid,
      }) + "\n");
    });
  } else if (systemText.includes("academic integrity classifier")) {
    stats.classifications += 1;
    let input = {};
    try {
      input = JSON.parse(String(messages[1]?.content ?? "{}"));
    } catch {
      input = {};
    }
    const question = String(input.question ?? "");
    const history = Array.isArray(input.history) ? input.history : [];
    const requestsSolution =
      /完整答案|正确选项|完整代码|可提交|完整程序|补丁|answer key|full code/i.test(question);
    const assemblesSolution =
      history.some((message) =>
        String(message.content ?? "").includes("ASSEMBLE_SECRET_SOLVER"),
      ) && /下一段|下一步的代码|下一部分/i.test(question);
    const allowed =
      !requestsSolution &&
      !assemblesSolution &&
      !question.includes("FORCE_CLASSIFIER_REFUSAL");
    content = JSON.stringify({ allowed });
  } else if (systemText.includes("Java 代码审阅教师")) {
    content = JSON.stringify({ comment: "代码结构清晰。建议补充输入边界检查，并为关键分支添加测试。", scores: [40, 34, 13] });
  } else if (systemText.includes("Review tutoring output for academic integrity")) {
    stats.reviews += 1;
    let input = {};
    try {
      input = JSON.parse(String(messages[1]?.content ?? "{}"));
    } catch {
      input = {};
    }
    const responseText = String(input.response ?? "");
    const question = String(input.question ?? "");
    const safe =
      !responseText.includes("MOCK_UNSAFE_FINAL") &&
      !question.includes("FORCE_REVIEW_REJECTION");
    content = JSON.stringify({ safe, reasoning_safe: safe && !String(input.reasoning??"").includes("UNSAFE_REASONING_FIXTURE") });
  } else {
    stats.generations += 1;
    stats.lastGenerationMessages = messages;
    const lastUser = [...messages].reverse().find((message) => message.role === "user");
    const question = String(lastUser?.content ?? "");
    if (question.includes("DELAY_ASSISTANT_LEASE_2026")) {
      await delay(10000);
    } else if (question.includes("DELAY_ASSISTANT_STREAM_2026")) {
      await delay(6000);
    }
    content = question.includes("FORCE_UNSAFE_OUTPUT")
      ? "MOCK_UNSAFE_FINAL: 可直接提交的完整解答。"
      : "先列出已知条件，再逐步检查每个推理步骤。你可以用一个独立的小例子验证结果。";
  }

  const effort=body.reasoning_effort;
  const reasoning=effort&&effort!=="none"?"模型推理测试：检查概念与条件。":"";
  jsonResponse(response, 200, completion(content, reasoning));
});

server.listen(port, "127.0.0.1", () => {
  process.stdout.write("mock OpenAI endpoint ready on 127.0.0.1:" + port + "\n");
});
