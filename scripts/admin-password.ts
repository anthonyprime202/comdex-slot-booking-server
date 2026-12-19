import { emitKeypressEvents } from "node:readline";
import { encodePasswordHash } from "../src/config/password-hash";

if (!process.stdin.isTTY || !process.stdout.isTTY)
  throw new Error(
    "Run in an interactive terminal. Password arguments and pipes are not accepted.",
  );
async function hidden(prompt: string): Promise<string> {
  process.stdout.write(prompt);
  emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    function done() {
      process.stdin.off("keypress", key);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write("\n");
    }
    function key(text: string, event: { name?: string; ctrl?: boolean }) {
      if (event.ctrl && event.name === "c") {
        done();
        reject(new Error("Cancelled"));
      } else if (event.name === "return") {
        done();
        resolve(value);
      } else if (event.name === "backspace") value = value.slice(0, -1);
      else if (text && !event.ctrl && !/[\x00-\x1f\x7f]/.test(text))
        value += text;
    }
    process.stdin.on("keypress", key);
  });
}
const password = await hidden("New admin password (hidden): ");
if (password.length < 16 || password.length > 256)
  throw new Error("Use 16–256 characters.");
if (password !== (await hidden("Confirm password (hidden): ")))
  throw new Error("Passwords differ.");
console.log(
  encodePasswordHash(await Bun.password.hash(password, {
    algorithm: "argon2id",
    memoryCost: 65536,
    timeCost: 3,
  })),
);
export {};
