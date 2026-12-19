export type MusicData = [
  title: string,
  artist: string,
  album: string,
  duration: number,
  youtubeId: string,
  thumbnailUrl: string,
];

let ytmModule: typeof import("node-youtube-music") | null = null;

async function getYtMusic() {
  if (!ytmModule) {
    ytmModule = await import("node-youtube-music");
  }
  return ytmModule;
}

export async function searchArtist(artist: string) {
  const ytm = await getYtMusic();
  const artists = await ytm.searchArtists(artist);
  return artists[0];
}

export async function searchMusic(title: string): Promise<MusicData> {
  const ytm = await getYtMusic();
  const music = await ytm.searchMusics(title);
  const first = music[0];
  if (!first) {
    throw new Error(`No music found for: ${title}`);
  }

  const musicData: MusicData = [
    first.title ?? "",
    first.artists?.[0]?.name ?? "",
    first.album ?? "",
    first.duration?.totalSeconds ?? 0,
    first.youtubeId ?? "",
    first.thumbnailUrl ?? "",
  ];

  return musicData;
}

export async function searchAlbum(album: string): Promise<string | undefined> {
  const ytm = await getYtMusic();
  const albums = await ytm.searchAlbums(album);
  return albums[0]?.albumId;
}

// requires id passed from searchAlbum
export async function listAlbumSongs(albumId: string) {
  const ytm = await getYtMusic();
  const albumSongs = await ytm.listMusicsFromAlbum(albumId);
  console.log(albumSongs);
  return albumSongs;
}

export default {
  searchArtist,
  searchMusic,
  searchAlbum,
  listAlbumSongs,
};
