import express, { Request, Response } from "express";
import path from "path";
import fs from "fs";
import { getLyrics } from "./api/lrclib";
import { browseCatalog } from "./api/search";
import { createBrowseCache } from "./api/browse-cache";
import { getDefaultCacheFile } from "./api/ttl-cache";
import { getAlbum } from "./api/album";
import { getArtist } from "./api/artist";
import { createAlbumHandler } from "./routes/album";
import { createArtistHandler } from "./routes/artist";
import { createSearchHandler } from "./routes/search";

function loadEnvIfPresent(): void {
  const envPath = path.resolve(process.cwd(), ".env");
  if (fs.existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

loadEnvIfPresent();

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
const browseCache = createBrowseCache(() => browseCatalog(25), {
  filePath: getDefaultCacheFile("browse.json"),
});

// necessary to pull data from POST
const urlencodedParser = express.urlencoded({ extended: false });

app.use(express.static(frontendSrcDir));
app.set("view engine", "ejs");
app.enable("view cache");

const searchHandler = createSearchHandler({
  getBrowseSnapshot: () => browseCache.getSnapshot(),
  viewPath: path.join(htmlDir, "search-page"),
});

const albumHandler = createAlbumHandler({
  getAlbum,
  viewPath: path.join(htmlDir, "album-page"),
});

const artistHandler = createArtistHandler({
  getArtist,
  viewPath: path.join(htmlDir, "artist-page"),
});

app.get("/", searchHandler);
app.get("/album/:browseId", albumHandler);
app.get("/artist/:browseId", artistHandler);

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
          lyricsData: result.lyrics,
          ytUrl: result.youtubeUrl,
          thumbnailUrl: result.thumbnailUrl,
        });
      })
      .catch((error) => {
        console.error("Error retrieving lyrics:", error);
        res.status(500).send("Error retrieving song lyrics");
      });
  },
);

app.get("/search", searchHandler);

export { app };

if (process.env.NODE_ENV !== "test") {
  app.listen(port, () => {
    console.log("App listening on port " + port);
    browseCache.warm();
  });
}

export default app;
