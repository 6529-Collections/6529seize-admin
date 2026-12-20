"use strict";

const busboy = require("busboy");
const express = require("express");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { finished, pipeline } = require("node:stream/promises");

const budget = { fields: 20 * 1024 * 1024, files: 200 * 1024 * 1024 };
const json = express.json({ limit: budget.fields });
const urlencoded = express.urlencoded({ extended: false, limit: budget.fields });

function parsed(req, fields, files = Object.create(null)) {
  req.fields = fields;
  req.files = files;
  req.express_formidable = { parsed: true };
}

function formError(status = 400) {
  return Object.assign(new Error("Invalid form data"), { status });
}

async function multipart(req, directory, paths, limits) {
  const fields = Object.create(null);
  const files = Object.create(null);
  let fieldBytes = 0;
  let fileBytes = 0;
  let failure;
  let parser;
  try {
    parser = busboy({
      headers: req.headers,
      defParamCharset: "utf8",
      limits: {
        fieldSize: limits.fields + 1,
        fileSize: limits.files + 1,
        fields: 1000,
        files: directory ? 1000 : 0,
      },
    });
  } catch {
    throw formError();
  }

  const writes = [];
  const tooLarge = () => {
    if (failure) return;
    failure = formError(413);
    req.unpipe(parser);
    // Let Busboy finish the current event before it tears down a file stream.
    queueMicrotask(() => parser.destroy(failure));
  };
  parser.on("fieldsLimit", tooLarge);
  parser.on("filesLimit", tooLarge);
  parser.on("field", (name, value, info) => {
    fieldBytes += Buffer.byteLength(value);
    if (info.valueTruncated || fieldBytes > limits.fields) tooLarge();
    if (!failure) fields[name] = value;
  });
  parser.on("file", (name, stream, info) => {
    if (!directory || !/^(distribution|photo[0-9]+)$/.test(name)) {
      failure ??= formError();
    }
    if (failure || !info.filename) {
      stream.on("error", () => parser.destroy(formError()));
      stream.resume();
      return;
    }

    // The ordinal belongs to this request. Client filenames are metadata only.
    const target = path.join(directory, String(paths.length));
    paths.push(target);
    files[name] = { path: target, name: info.filename, type: info.mimeType };
    stream.on("limit", tooLarge);
    const output = fs.createWriteStream(target, { flags: "wx", mode: 0o600 });
    const write = pipeline(stream, async function* countBytes(chunks) {
      for await (const chunk of chunks) {
        fileBytes += chunk.length;
        if (fileBytes > limits.files) tooLarge();
        if (!failure) yield chunk;
      }
    }, output);
    writes.push(write.catch((error) => {
      failure ??= error;
      parser.destroy(error);
    }));
  });

  const abort = () => parser.destroy(formError());
  req.once("aborted", abort);
  req.once("error", abort);
  try {
    const done = finished(parser, { cleanup: true });
    if (req.aborted) abort();
    else req.pipe(parser);
    await done;
  } catch {
    failure ??= formError();
    req.unpipe(parser);
    req.resume();
  } finally {
    req.off("aborted", abort);
    req.off("error", abort);
    await Promise.all(writes);
  }
  if (failure) throw failure;
  parsed(req, fields, files);
}

// AdminJS installs this between its session and authentication middleware.
// Leave the distribution stream untouched until the protected route runs.
function parse() {
  return function adminForm(req, res, next) {
    if (req.express_formidable?.parsed) return next();
    if (req.is("multipart/form-data")) {
      if (req.method === "POST" && /^\/upload\/?$/i.test(req.path)) return next();
      multipart(req, null, [], budget).then(() => next(), next);
      return;
    }
    const read = req.is("application/json") ? json : urlencoded;
    read(req, res, (error) => {
      if (error) return next(error);
      parsed(req, req.body ?? {});
      next();
    });
  };
}

function withDistributionUpload(handler, limits = budget) {
  return async function distributionUpload(req, res, next) {
    const paths = [];
    let directory;
    try {
      if (req.is("multipart/form-data")) {
        directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "distribution-"));
        await multipart(req, directory, paths, limits);
      }
      await handler(req, res);
    } catch (error) {
      next(error);
    } finally {
      // A response can close before the CSV transaction reads the last photo.
      if (directory) {
        const cleanup = paths.map((file) => fs.promises.unlink(file));
        await Promise.allSettled(cleanup);
        await fs.promises.rmdir(directory).catch(() => {
          console.error("Could not remove temporary distribution files");
        });
      }
    }
  };
}

module.exports = parse;
module.exports.parse = parse;
module.exports.withDistributionUpload = withDistributionUpload;
