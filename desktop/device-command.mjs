import { createConnection } from "node:net";
import { writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { validate } from "./extension/actions.mjs";
const [path, json] = process.argv.slice(2);
const cmd = validate(JSON.parse(json));
const socket = createConnection(path);
socket.write(JSON.stringify(cmd) + "\n");
let data = "";
socket.setEncoding("utf8");
for await (const part of socket) data += part;
const { error, result } = JSON.parse(data);
if (error) throw Error(error);
if (cmd.element && !Array.isArray(result?.structure?.levels))
  throw Error("设备未返回元素诊断，请检查扩展版本");
if (cmd.table && !Array.isArray(result?.structure?.rows))
  throw Error("设备未返回表格诊断，请检查扩展版本");
if (result?.image) {
  const file = dirname(path) + "/" + randomUUID() + ".jpg";
  await writeFile(file, Buffer.from(result.image, "base64"), { mode: 0o600 });
  delete result.image;
  result.file = file;
}
console.log(JSON.stringify(result));
