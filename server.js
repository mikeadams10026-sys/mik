
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 10000;
const publicFolder = path.join(__dirname, "public");

const server = http.createServer((req, res) => {
  const requestedPath = decodeURIComponent(req.url.split("?")[0]);
  const fileName = requestedPath === "/" ? "index.html" : requestedPath.slice(1);
  const filePath = path.resolve(publicFolder, fileName);

  if (!filePath.startsWith(publicFolder + path.sep)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end("Page not found");
    }

    res.writeHead(200, {
      "Content-Type": fileName.endsWith(".html") ? "text/html" : "text/plain"
    });
    res.end(data);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("Complant Technologies is running on port " + PORT);
});
