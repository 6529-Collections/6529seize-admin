"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { PassThrough } = require("node:stream");
const test = require("node:test");
const express = require("express");
const AdminJS = require("adminjs");
const { buildAuthenticatedRouter } = require("@adminjs/express");
const forms = require("express-formidable");

const email = "form@example.test";

async function setup(t, handle, limits) {
  const app = express();
  const admin = new AdminJS({ rootPath: "/", loginPath: "/login", resources: [] });
  // Exercise the installed AdminJS router without generating a UI bundle.
  admin.initialize = async () => {};
  admin.renderLogin = async () => "Sign in";
  const router = buildAuthenticatedRouter(
    admin,
    {
      cookieName: "form-test",
      cookiePassword: randomUUID(),
      authenticate: async (value, input) =>
        value === email && input === "fixture" ? { email } : null,
    },
    null,
    { resave: false, saveUninitialized: false }
  );
  app.use("/", router);
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.post("/upload", forms.withDistributionUpload(handle, limits));
  app.post("/edit", forms(), (req, res) => {
    res.json({ ...req.fields, ...req.files, parsed: req.express_formidable.parsed });
  });
  app.use((err, req, res, next) => {
    res.status(err.status || 500).end();
  });

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const origin = "http://127.0.0.1:" + server.address().port;
  const request = (url, init = {}) => fetch(origin + url, { ...init, redirect: "manual" });
  const login = await request("/login", {
    method: "POST",
    body: new URLSearchParams({ email, password: "fixture" }),
  });
  assert.equal(login.status, 302);
  assert.equal(login.headers.get("location"), "/");
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const post = (url, body, headers) =>
    request(url, { method: "POST", body, headers: { cookie, ...headers } });
  return { request, post };
}

function upload(csv, photos) {
  const body = new FormData();
  if (csv) body.append("distribution", new Blob(["id\n1"], { type: "text/csv" }), "card.csv");
  body.append("card_id", "7");
  body.append("contract", "demo");
  if (csv) body.append("snapshot_block", "123");
  for (let index = 0; index < photos; index++) {
    body.append("photo" + index, new Blob(["data" + index], { type: "image/png" }),
      "caf\u00e9-" + index + ".png");
  }
  return body;
}

async function expectCleaned(directory) {
  // A response may arrive before the handler has left its finally block.
  for (let i = 0; i < 100; i++) {
    try {
      await fs.stat(directory);
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    await delay(10);
  }
  assert.fail("Temporary distribution directory still exists");
}

test("the installed router keeps login, redirects, flat edit fields and JSON arrays", async (t) => {
  let calls = 0;
  const { request, post } = await setup(t, (_req, res) => {
    calls++;
    res.sendStatus(204);
  });
  const denied = await request("/upload", { method: "POST", body: upload(true, 1) });
  assert.equal(denied.status, 302);
  assert.equal(denied.headers.get("location"), "/login");
  assert.equal(calls, 0);
  const edit = new FormData();
  edit.append("address.city", "first");
  edit.append("address.city", "second");
  edit.append("items[0]", "");
  const result = await post("/edit", edit);
  assert.deepEqual(await result.json(), {
    "address.city": "second", "items[0]": "", parsed: true,
  });
  const json = await post("/edit", JSON.stringify({ ids: [1, 2] }), {
    "content-type": "application/json",
  });
  assert.deepEqual(await json.json(), { ids: [1, 2], parsed: true });
  const encoded = await post("/edit", new URLSearchParams("x=1&x=2"));
  assert.deepEqual(await encoded.json(), { x: ["1", "2"], parsed: true });
  const empty = await post("/edit");
  assert.deepEqual(await empty.json(), { parsed: true });
});

test("CSV only, photos only and mixed forms preserve names, bytes and file lifetime", async (t) => {
  let directory;
  let seen;
  const { post } = await setup(t, async (req, res) => {
    const names = Object.keys(req.files);
    directory = path.dirname(req.files[names[0]].path);
    const fileData = {};
    for (const key of names) {
      const item = req.files[key];
      const text = await fs.readFile(item.path, "utf8");
      fileData[key] = [item.name, item.type, text];
    }
    seen = { fields: { ...req.fields }, fileData };
    res.sendStatus(204);
  });
  for (const [csv, count] of [[true, 0], [false, 2], [true, 2]]) {
    const result = await post("/upload", upload(csv, count));
    assert.equal(result.status, 204);
    const fields = { contract: "demo", card_id: "7" };
    const fileData = {};
    if (csv) {
      fields.snapshot_block = "123";
      fileData.distribution = ["card.csv", "text/csv", "id\n1"];
    }
    for (let i = 0; i < count; i++) {
      fileData["photo" + i] = ["caf\u00e9-" + i + ".png", "image/png", "data" + i];
    }
    assert.deepEqual(seen, { fields, fileData });
    await expectCleaned(directory);
  }
});

test("fields and files share independent request-wide byte limits", async (t) => {
  let calls = 0;
  const { post } = await setup(t, (_req, res) => {
    calls++;
    res.sendStatus(204);
  }, { files: 9, fields: 8 });
  assert.equal((await post("/upload", upload(true, 1))).status, 204);
  assert.equal((await post("/upload", upload(false, 2))).status, 413);
  const over = upload(true, 0);
  over.append("more", "x");
  assert.equal((await post("/upload", over)).status, 413);
  assert.equal(calls, 1);
});

test("handler errors release the private upload directory", async (t) => {
  let directory;
  const { post } = await setup(t, async (req) => {
    directory = path.dirname(req.files.distribution.path);
    throw new Error("test processing failure");
  });
  assert.equal((await post("/upload", upload(true, 1))).status, 500);
  await expectCleaned(directory);
});

test("closing the response early leaves files usable until the handler settles", async (t) => {
  let directory;
  let release;
  let result;
  const ready = new Promise((resolve) => { release = resolve; });
  const { post } = await setup(t, async (req, res) => {
    directory = path.dirname(req.files.photo0.path);
    res.sendStatus(204);
    await ready;
    result = await fs.readFile(req.files.photo0.path, "utf8");
  });
  try {
    assert.equal((await post("/upload/", upload(false, 1))).status, 204);
    await fs.stat(directory);
  } finally {
    release();
  }
  await expectCleaned(directory);
  assert.equal(result, "data0");
});

test("ordinary AdminJS forms accept fields only", async (t) => {
  const { request, post } = await setup(t, () => assert.fail("unexpected upload"));
  const file = upload(false, 1);
  const result = await post("/edit", file);
  assert.equal(result.status, 413);
  const signIn = await request("/login", { method: "POST", body: upload(true, 0) });
  assert.equal(signIn.status, 413);
});

test("a cancelled distribution never reaches the handler", async () => {
  const input = new PassThrough();
  input.is = (type) => type === "multipart/form-data";
  input.headers = { "content-type": "multipart/form-data; boundary=form" };
  const started = once(input, "resume");
  let calls = 0;
  const handler = forms.withDistributionUpload(() => { calls++; });
  let issue;
  const parsed = handler(input, {}, (error) => { issue = error; });
  input.write("--form\r\nContent-Disposition: form-data; name=\"distribution\"; filename=\"a.csv\"\r\n\r\nid");
  await started;
  await new Promise((resolve) => setImmediate(resolve));
  input.emit("aborted");
  input.end();
  await parsed;
  assert.equal(issue.status, 400);
  assert.equal(calls, 0);
});
