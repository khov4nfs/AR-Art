import assert from "node:assert/strict";
import test from "node:test";
import { arMediaMimeType, arPublicMediaUrl, matchesArMediaHeader, validArMediaPath } from "./ar-media-path.ts";

const id = "4b93fe6a-0807-4d93-a89a-61a6aa2d005d";
test("accepts exactly the managed AR object structure", () => {
  assert.equal(validArMediaPath(id + "/target.mind"), true);
  assert.equal(validArMediaPath(id + "/target.png"), true);
  assert.equal(validArMediaPath(id + "/foreground.png"), true);
  assert.equal(arMediaMimeType(id + "/foreground.png"), "image/png");
  assert.equal(validArMediaPath(id + "/foreground.svg"), false);
  assert.equal(validArMediaPath(id + "/layers/01-e67e8c1a.mp4"), true);
  assert.equal(arPublicMediaUrl(id + "/target.png"), "/uploads/ar/" + id + "/target.png");
  assert.equal(arMediaMimeType(id + "/target.mind"), "application/octet-stream");
});
test("rejects traversal, disguised executables and unrelated uploads", () => {
  for (const file of [
    "../secret", id + "/../data/cms-store.json", id + "/target.svg",
    id + "/target.png.exe", id + "/layers/.env", id + "/layers/01-abc.htm",
    id + "/layers%2Ffile.mp4", id + "/foo.jpg", id + "/target\\evil.jpg",
  ]) assert.equal(validArMediaPath(file), false, file);
});
test("rejects masquerading SVG/HTML as a PNG upload", () => {
  const png = id + "/target.png";
  assert.equal(matchesArMediaHeader(png, Buffer.from("<script>alert(1)</script>")), false);
  assert.equal(matchesArMediaHeader(png, Buffer.from("89504e470d0a1a0a0000", "hex")), true);
});

test("allows versioned media without allowing arbitrary new paths",()=>{
  const rev=id+"/revisions/"+"a".repeat(32)+"/";
  for(const name of ["target.png","foreground.png","overlay.mp4"])assert.ok(validArMediaPath(rev+name));
  assert.equal(validArMediaPath(rev+"evil.svg"),false);
  assert.equal(validArMediaPath(rev+"../target.png"),false);
  assert.equal(validArMediaPath(id+"/revisions/short/target.png"),false);
});


test("accepts arbitrary positive additional object reference indices", () => {
  for (const i of [2,6,7,10,100,10000]) {
    assert.ok(validArMediaPath(id + "/references/" + i + "/target.png"));
    assert.ok(validArMediaPath(id + "/references/" + i + "/foreground.png"));
  }
  for (const file of ["references/1/target.png","references/0/target.png","references/01/target.png","references/-2/target.png","references/2/evil.png","references/2/../target.png"])
    assert.equal(validArMediaPath(id + "/" + file), false);
});
