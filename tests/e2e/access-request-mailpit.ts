import { browserQA } from "./isolated-browser-context";
import { execFileSync } from "node:child_process";

// Read-only adapter for the existing QA Mailpit, which has no host HTTP port.
// Mail bodies and links remain in process memory and never enter attachments.
export function accessRequestMessages(
  email: string,
): { id: string; text: string }[] {
  const context = browserQA();
  if (
    process.env.INC001_QA_ACCESS_REQUEST !== "contract119-approved" ||
    process.env.INC001_BASE_URL !==
      (context?.base_url || "http://127.0.0.1:15176") ||
    !/^qa-access-request-(approve|reject)-[a-f0-9-]+@acceptance\.test$/.test(
      email,
    )
  ) {
    throw new Error(
      "Mailpit read requires the approved synthetic QA recipient",
    );
  }
  const image = process.env.INC001_QA_BACKEND_IMAGE || "";
  if (!/^sha256:[a-f0-9]{64}$/.test(image))
    throw new Error("Root must provide the frozen QA backend image");
  const project = context?.project || "tfm-platform-qa-63356fc05c24";
  const container = `${project}-backend-1`;
  try {
    const identity = execFileSync(
      "docker",
      [
        "inspect",
        "--format",
        '{{.Image}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}',
        container,
      ],
      { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 10_000 },
    ).trim();
    if (identity !== `${image}|${project}|backend`) throw new Error();
    const program = `import json,sys,urllib.request,urllib.parse
email=json.load(sys.stdin)["email"]
base="http://mailpit:8025/api/v1/"
def read(path):
    with urllib.request.urlopen(base+path, timeout=3) as response:
        return json.load(response)
inbox=read("search?limit=20&query="+urllib.parse.quote("to:"+email))
result=[]
for item in inbox.get("messages",[]):
    detail=read("message/"+urllib.parse.quote(item["ID"],safe=""))
    if any(to.get("Address", "").lower()==email for to in detail.get("To", [])):
        result.append({"id":item["ID"],"text":detail.get("Text", "")})
print(json.dumps(result))`;
    const output = execFileSync(
      "docker",
      ["exec", "-i", container, "python", "-c", program],
      {
        input: JSON.stringify({ email }),
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 15_000,
        maxBuffer: 128 * 1024,
      },
    );
    return JSON.parse(output);
  } catch {
    throw new Error("Isolated QA Mailpit read failed; private output omitted");
  }
}
