import express, { Request, Response } from "express";
import bodyParser from "body-parser";
import path from "path";
import fs from "fs";
import { getLyrics } from "./api/lrclib";

const app = express();
const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

function findFrontendDir(): string {
  const candidates = [
    path.join(__dirname, "..", "..", "frontend", "src"),
    path.join(__dirname, "..", "frontend", "src"),
    path.resolve(process.cwd(), "frontend", "src"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      return dir;
    }
  }
  return path.resolve(process.cwd(), "frontend", "src");
}

const frontendSrcDir = findFrontendDir();
const htmlDir = path.join(frontendSrcDir, "html");

// necessary to pull data from POST
const urlencodedParser = bodyParser.urlencoded({ extended: false });

app.use(express.static(frontendSrcDir));
app.set("view engine", "ejs");

app.get("/", (_: Request, res: Response) => {
  res.render(path.join(htmlDir, "index"));
});

interface PlayRequestBody {
  songName?: string;
}

app.post(
  "/play",
  urlencodedParser,
  (req: Request<unknown, unknown, PlayRequestBody>, res: Response) => {
    const songName = req.body?.songName ?? "";
    getLyrics(songName)
      .then((result) => {
        res.render(path.join(htmlDir, "play"), {
          lyrics: result.plainLyrics,
          ytUrl: result.youtubeUrl,
          timestampsArr: result.timestamps,
          thumbnailUrl: result.thumbnailUrl,
        });
      })
      .catch((error) => {
        console.error("Error retrieving lyrics:", error);
        res.status(500).send("Error retrieving song lyrics");
      });
  }
);

app.get("/search", (_: Request, res: Response) => {
  res.render(path.join(htmlDir, "search-page"));
});

export { app };

if (process.env.NODE_ENV !== "test") {
  app.listen(port, () => {
    console.log("App listening on port " + port);
  });
}

export default app;
