/* Local photo detection. This file is both a page module and a classic worker. */
(function () {
  "use strict";
  var MAX_BYTES = 20 * 1024 * 1024;
  var MAX_PIXELS = 50000000;
  var EDGE = 1280;
  function exifOrientation(bytes, start, end) {
    var v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (start + 6 <= end && v.getUint32(start) === 0x45786966 && v.getUint16(start + 4) === 0) { start += 6; }
    if (start + 8 > end) { return 1; }
    var order = v.getUint16(start);
    if (order !== 0x4949 && order !== 0x4d4d) { return 1; }
    var little = order === 0x4949;
    if (v.getUint16(start + 2, little) !== 42) { return 1; }
    var offset = v.getUint32(start + 4, little);
    var p = start + offset;
    if (offset < 8 || p + 2 > end) { return 1; }
    var count = v.getUint16(p, little);
    p += 2;
    for (var i = 0; i < count && p + 12 <= end; i++, p += 12) {
      if (v.getUint16(p, little) === 0x0112 && v.getUint16(p + 2, little) === 3 && v.getUint32(p + 4, little) === 1) {
        var value = v.getUint16(p + 8, little);
        return value >= 1 && value <= 8 ? value : 1;
      }
    }
    return 1;
  }
  function photoSize(bytes) {
    var v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var size = null;
    var orientation = 1;
    function oriented() { return orientation >= 5 && orientation <= 8 ? [size[1], size[0]] : size; }
    if (bytes.length >= 24 && v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a) {
      size = [v.getUint32(16), v.getUint32(20)];
      for (var chunk = 8; chunk + 12 <= bytes.length;) {
        var pngLength = v.getUint32(chunk);
        var pngEnd = chunk + 8 + pngLength;
        if (pngEnd + 4 > bytes.length) { break; }
        if (v.getUint32(chunk + 4) === 0x65584966) { orientation = exifOrientation(bytes, chunk + 8, pngEnd); }
        chunk = pngEnd + 4;
      }
      return oriented();
    }
    if (bytes.length > 4 && bytes[0] === 255 && bytes[1] === 216) {
      var p = 2;
      while (p + 8 < bytes.length) {
        if (bytes[p++] !== 255) { break; }
        while (bytes[p] === 255) { p++; }
        var marker = bytes[p++];
        if (marker === 217 || marker === 218) { break; }
        if (marker === 1 || (marker >= 208 && marker <= 215)) { continue; }
        if (p + 2 > bytes.length) { break; }
        var length = v.getUint16(p);
        if (length < 2 || p + length > bytes.length) { break; }
        if (marker === 225 && length >= 8 && v.getUint32(p + 2) === 0x45786966 && v.getUint16(p + 6) === 0) { orientation = exifOrientation(bytes, p + 2, p + length); }
        if ([192,193,194,195,197,198,199,201,202,203,205,206,207].indexOf(marker) >= 0 && length >= 7) {
          size = [v.getUint16(p + 5), v.getUint16(p + 3)];
        }
        p += length;
      }
      if (size) { return oriented(); }
    }
    if (bytes.length >= 30 && v.getUint32(0) === 0x52494646 && v.getUint32(8) === 0x57454250) {
      var type = v.getUint32(12);
      if (type === 0x56503858) {
        if (bytes[20] & 2) { throw new Error("Choose a still photo, not an animation."); }
        size = [1 + bytes[24] + bytes[25] * 256 + bytes[26] * 65536, 1 + bytes[27] + bytes[28] * 256 + bytes[29] * 65536];
      }
      if (type === 0x56503820 && bytes[23] === 157 && bytes[24] === 1 && bytes[25] === 42) { size = [v.getUint16(26, true) & 16383, v.getUint16(28, true) & 16383]; }
      if (type === 0x5650384c && bytes[20] === 47) { size = [1 + ((bytes[22] & 63) << 8 | bytes[21]), 1 + ((bytes[24] & 15) << 10 | bytes[23] << 2 | bytes[22] >> 6)]; }
      for (var webp = 12; webp + 8 <= bytes.length;) {
        var webpLength = v.getUint32(webp + 4, true);
        var webpEnd = webp + 8 + webpLength;
        if (webpEnd > bytes.length) { break; }
        if (v.getUint32(webp) === 0x45584946) { orientation = exifOrientation(bytes, webp + 8, webpEnd); }
        webp = webpEnd + (webpLength % 2);
      }
      if (size) {
        var webpSize = oriented();
        webpSize.ambiguous = orientation >= 5;
        return webpSize;
      }
    }
    throw new Error("Choose a JPEG, PNG or WebP photo. If this photo will not open, use the room choices below.");
  }
  var SCAN_SIZE = 640;
  async function decodePhoto(file) {
    var bitmap;
    if (!file || !file.size || file.size > MAX_BYTES) { throw new Error("Choose a photo smaller than 20 MB."); }
    var bytes = new Uint8Array(await file.arrayBuffer());
    var size = photoSize(bytes);
    bytes = null;
    if (!size[0] || !size[1] || size[0] > 16384 || size[1] > 16384 || size[0] * size[1] > MAX_PIXELS) { throw new Error("This photo is too large. Choose a smaller photo or use the room choices below."); }
    var scale = Math.min(1, EDGE / Math.max(size[0], size[1]));
    var decode = { imageOrientation: "from-image" };
    if (scale < 1) {
      decode.resizeQuality = "high";
      if (size.ambiguous) {
        // Browsers differ on WebP EXIF. A proportional first decode reveals
        // the native axes while staying bounded in either orientation.
        decode.resizeWidth = Math.floor(EDGE * Math.min(size[0], size[1]) / Math.max(size[0], size[1]));
        if (decode.resizeWidth < 1) { throw new Error("Choose a less narrow photo or use the room choices below."); }
      } else {
        decode.resizeWidth = Math.max(1, Math.round(size[0] * scale));
        decode.resizeHeight = Math.max(1, Math.round(size[1] * scale));
      }
    }
    bitmap = await createImageBitmap(file, decode);
    if (scale < 1 && size.ambiguous && bitmap.width >= bitmap.height && bitmap.width < EDGE) {
      // Restore full useful resolution when native decoding kept landscape.
      bitmap.close();
      bitmap = null;
      bitmap = await createImageBitmap(file, { imageOrientation: "from-image", resizeWidth: EDGE, resizeQuality: "high" });
    }
    if (bitmap.width > EDGE || bitmap.height > EDGE) { bitmap.close(); throw new Error("Choose a smaller photo or use the room choices below."); }
    return bitmap;
  }
  function readPixels(photo, canvas) {
    try {
      var ctx = canvas.getContext("2d", {willReadFrequently:true});
      ctx.imageSmoothingQuality = "medium";
      ctx.drawImage(photo, 0, 0, SCAN_SIZE, SCAN_SIZE);
      return ctx.getImageData(0, 0, SCAN_SIZE, SCAN_SIZE).data;
    } finally { canvas.width = 1; canvas.height = 1; }
  }
  async function preparePagePixels(file) {
    var bitmap = await decodePhoto(file);
    try {
      var canvas = document.createElement("canvas");
      canvas.width = SCAN_SIZE; canvas.height = SCAN_SIZE;
      return readPixels(bitmap, canvas);
    } finally { bitmap.close(); }
  }
  if (typeof document !== "undefined") {
    window.TaskChallengeRoomScan = {
      scan: function (file, options) {
        options = options || {};
        return new Promise(function (resolve, reject) {
          if (!window.Worker || !window.createImageBitmap) {
            reject(new Error("Photo scanning is not supported in this browser. Use the room choices below.")); return;
          }
          if (!file || !file.size || file.size > MAX_BYTES) { reject(new Error("Choose a photo smaller than 20 MB, or use the room choices below.")); return; }
          var worker;
          var timer;
          var done = false;
          function finish(error, result) {
            if (done) { return; }
            done = true;
            clearTimeout(timer);
            if (options.signal) { options.signal.removeEventListener("abort", abort); }
            if (worker) { worker.terminate(); }
            if (error) { reject(error); } else { resolve(result); }
          }
          function abort() { finish(new DOMException("Photo scan cancelled.", "AbortError")); }
          if (options.signal && options.signal.aborted) { abort(); return; }
          try {
            worker = new Worker(new URL("./room-scan.mjs", document.baseURI), { name: "task-challenge-room-scan" });
            if (options.signal) { options.signal.addEventListener("abort", abort, { once: true }); }
            timer = setTimeout(function () { finish(new Error("The scan took too long. Try a smaller photo or use the room choices below.")); }, 90000);
            worker.onmessage = function (event) {
              var data = event.data || {};
              if (data.preparePixels) {
                preparePagePixels(file).then(function (pixels) {
                  if (!done) { worker.postMessage({pixels:pixels, targets:options.targets || []}, [pixels.buffer]); }
                }).catch(function (error) { finish(error); });
              } else if (data.status) { if (options.onProgress) { options.onProgress(data.status); } }
              else if (data.error) { finish(new Error(data.error)); }
              else if (Array.isArray(data.ids)) { finish(null, data.ids); }
            };
            worker.onerror = function (event) { event.preventDefault(); finish(new Error("Photo scanning is unavailable here. Connect once to load it, or use the room choices below.")); };
            worker.postMessage({file:file, targets:options.targets || [], pageCanvas:!window.OffscreenCanvas});
          } catch (error) { finish(new Error("Photo scanning is unavailable here. Use the room choices below.")); }
        });
      }
    };
    return;
  }
  // COCO indices from the pinned D-FINE model card. The app saves only host-confirmed IDs.
  var modelLabels = {13:"bench",32:"sports ball",39:"bottle",41:"cup",44:"spoon",45:"bowl",
    56:"chair",57:"couch",58:"potted plant",60:"dining table",62:"tv",63:"laptop",
    65:"remote",73:"book",74:"clock",75:"vase",77:"teddy bear"};
  function supportsPrimary() {
    try { return WebAssembly.validate(Uint8Array.of(0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11)); }
    catch { return false; }
  }
  function boxOverlap(a, b) {
    var width = Math.max(0, Math.min(a.x+a.w,b.x+b.w) - Math.max(a.x,b.x));
    var height = Math.max(0, Math.min(a.y+a.h,b.y+b.h) - Math.max(a.y,b.y));
    var shared = width * height;
    return shared / (a.w*a.h + b.w*b.h - shared || 1);
  }
  function roomSuggestions(outputs, targets) {
    var logits = outputs.logits.data;
    var classes = outputs.logits.dims[2];
    var coords = outputs.pred_boxes.data;
    var byLabel = new Map(targets.map(function (target) { return [target.category,target.id]; }));
    var groups = new Map();
    // Each model query gets one winning label, including labels outside this game's list.
    for (var offset = 0; offset < logits.length; offset += classes) {
      var winner = 0;
      for (var c = 1; c < classes; c++) {
        if (logits[offset+c] > logits[offset+winner]) { winner = c; }
      }
      var id = byLabel.get(modelLabels[winner]);
      var score = 1 / (1 + Math.exp(-logits[offset+winner]));
      if (!id || score < 0.50) { continue; }
      var k = (offset / classes) * 4;
      var w = coords[k+2], h = coords[k+3];
      if (!(w > 0 && h > 0)) { continue; }
      if (!groups.has(id)) { groups.set(id,[]); }
      groups.get(id).push({score:score,x:coords[k]-w/2,y:coords[k+1]-h/2,w:w,h:h});
    }
    var accepted = [];
    groups.forEach(function (boxes, id) {
      boxes.sort(function (a,b) { return b.score-a.score; });
      var best = boxes[0];
      // Two separate moderate detections can corroborate a type. Duplicate boxes cannot.
      if (best.score >= 0.58 || boxes.some(function (box) { return boxOverlap(best,box) < 0.20; })) {
        accepted.push({id:id,score:best.score});
      }
    });
    return accepted.sort(function (a,b) { return b.score-a.score; }).slice(0,8).map(function (item) { return item.id; });
  }
  async function scanPrimary(rgba, targets, base) {
    self.importScripts(new URL("ort.wasm.min.js", base).href);
    var runtime = self.ort;
    runtime.env.wasm.numThreads = 1;
    runtime.env.wasm.wasmPaths = base.href;
    var size = SCAN_SIZE;
    var plane = size * size;
    var pixelData = new Float32Array(plane * 3);
    var input = new runtime.Tensor("float32", pixelData, [1,3,size,size]);
    var session;
    try {
      session = await runtime.InferenceSession.create(new URL("room-dfine-nano.onnx", base).href, {
        executionProviders:["wasm"], graphOptimizationLevel:"all"
      });
      self.postMessage({status:"Looking for room objects on this device."});
      for (var i = 0; i < plane; i++) {
        pixelData[i] = rgba[i*4] / 255;
        pixelData[i + plane] = rgba[i*4 + 1] / 255;
        pixelData[i + 2*plane] = rgba[i*4 + 2] / 255;
      }
      var outputs = await session.run({pixel_values:input});
      try {
        return roomSuggestions(outputs, targets);
      } finally {
        Object.values(outputs).forEach(function (output) { output.dispose(); });
      }
    } finally {
      input.dispose();
      if (session) { await session.release(); }
    }
  }
  self.onmessage = async function (event) {
    var bitmap = null;
    var detector = null;
    var canvas = null;
    try {
      var base = new URL("./", self.location.href);
      var requested = Array.isArray(event.data.targets) ? event.data.targets : [];
      if (event.data.pixels instanceof Uint8ClampedArray) {
        if (event.data.pixels.length !== SCAN_SIZE*SCAN_SIZE*4 || !supportsPrimary()) { throw new Error("Photo scanning is not supported in this browser."); }
        self.postMessage({status:"Loading the scanner on this device."});
        self.postMessage({ids:await scanPrimary(event.data.pixels, requested, base)});
        return;
      }
      if (event.data.pageCanvas || typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
        if (!supportsPrimary()) { throw new Error("Photo scanning is not supported in this browser. Use the room choices below."); }
        self.postMessage({preparePixels:true});
        return;
      }
      bitmap = await decodePhoto(event.data.file);
      canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      bitmap.close(); bitmap = null;
      self.postMessage({ status: "Loading the scanner on this device." });
      if (supportsPrimary()) {
        var pixels = readPixels(canvas, new OffscreenCanvas(SCAN_SIZE, SCAN_SIZE));
        var ids = await scanPrimary(pixels, requested, base);
        self.postMessage({ids:ids});
        return;
      }
      var vision = await import(new URL("vision-bundle.mjs", base).href);
      detector = await vision.ObjectDetector.createFromOptions({ wasmLoaderPath: new URL("scan-wasm.js", base).href, wasmBinaryPath: new URL("scan-wasm.wasm", base).href }, {
        baseOptions: { modelAssetPath: new URL("room-detector.tflite", base).href, delegate: "CPU" },
        runningMode: "IMAGE", scoreThreshold: 0.45, maxResults: 24
      });
      self.postMessage({ status: "Looking for room objects on this device." });
      var found = detector.detect(canvas);
      var targets = Array.isArray(event.data.targets) ? event.data.targets : [];
      var scores = Object.create(null);
      (found.detections || []).forEach(function (detection) {
        (detection.categories || []).forEach(function (category) {
          if (!(category.score >= 0.45)) { return; }
          var name = String(category.categoryName || category.displayName || "").toLowerCase().trim();
          var target = targets.find(function (item) { return item.category === name; });
          if (target) { scores[target.id] = Math.max(scores[target.id] || 0, category.score); }
        });
      });
      self.postMessage({ ids: Object.keys(scores).sort(function (a, b) { return scores[b] - scores[a]; }).slice(0, 8) });
    } catch (error) {
      var known = error && /^(Choose |This photo|Photo scanning)/.test(error.message || "");
      self.postMessage({ error: known ? error.message : "Photo scanning could not finish. Try a JPEG or PNG photo, connect once to load the scanner, or use the room choices below." });
    } finally {
      if (bitmap) { bitmap.close(); }
      if (canvas) { canvas.width = 1; canvas.height = 1; }
      if (detector) { detector.close(); }
    }
  };
})();
