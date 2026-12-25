import json
import sys
from ytmusicapi import YTMusic


def configure_utf8_streams() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")


def pick_largest_thumbnail(items) -> str:
    if not isinstance(items, list):
        return ""
    best_url = ""
    best_area = -1
    for item in items:
        if not isinstance(item, dict):
            continue
        url = item.get("url")
        if not isinstance(url, str):
            continue
        stripped = url.strip()
        if not stripped:
            continue
        width = item.get("width")
        height = item.get("height")
        w = width if isinstance(width, (int, float)) and not isinstance(width, bool) else 0
        h = height if isinstance(height, (int, float)) and not isinstance(height, bool) else 0
        area = w * h
        if area > best_area:
            best_area = area
            best_url = stripped
    return best_url


def first_artist_name(item: dict) -> str:
    artists = item.get("artists")
    if not isinstance(artists, list) or not artists:
        return ""
    first = artists[0]
    if isinstance(first, dict):
        name = first.get("name")
        if isinstance(name, str):
            return name
    return ""


def extract_album_info(item: dict) -> tuple[str, str]:
    album = item.get("album")
    if not isinstance(album, dict):
        return "", ""
    name = album.get("name")
    album_id = album.get("id")
    return (
        name.strip() if isinstance(name, str) else "",
        album_id.strip() if isinstance(album_id, str) else "",
    )


def handle_song(ytmusic: YTMusic, query: str) -> int:
    results = ytmusic.search(query, filter="songs", limit=1)
    if not results or not isinstance(results[0], dict):
        print(f"No song found for query: {query}", file=sys.stderr)
        return 1

    song = results[0]
    title = song.get("title") if isinstance(song.get("title"), str) else ""
    artist = first_artist_name(song)
    album_name, _ = extract_album_info(song)
    duration_raw = song.get("duration_seconds")
    duration = (
        duration_raw
        if isinstance(duration_raw, (int, float)) and not isinstance(duration_raw, bool)
        else 0
    )
    video_id = song.get("videoId") if isinstance(song.get("videoId"), str) else ""
    thumbnail_url = pick_largest_thumbnail(song.get("thumbnails"))

    music_data = [title, artist, album_name, duration, video_id, thumbnail_url]
    print(json.dumps(music_data, ensure_ascii=False))
    return 0


def print_usage() -> None:
    print("Usage: ytmusic.py song <query>", file=sys.stderr)


def main(argv: list[str] | None = None) -> int:
    configure_utf8_streams()
    args = sys.argv[1:] if argv is None else argv
    if len(args) < 2 or args[0] != "song":
        print_usage()
        return 2

    return handle_song(YTMusic(), args[1])


if __name__ == "__main__":
    raise SystemExit(main())
