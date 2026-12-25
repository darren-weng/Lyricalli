import json
import re
import sys
from ytmusicapi import YTMusic

DEFAULT_LIMIT = 25
MAX_LIMIT = 50
TOP_SONGS_PLAYLIST_ID = "PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI"
YEAR_RE = re.compile(r"^\d{4}$")
YEAR_EXTRACT_RE = re.compile(r"\b(\d{4})\b")
ALBUM_BROWSE_ID_RE = re.compile(r"^MPRE[A-Za-z0-9_-]+$")
ALBUM_TYPES = {"Album", "Single", "EP"}


def configure_utf8_streams() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")


def clamp_limit(raw: str | None, default: int = DEFAULT_LIMIT) -> int:
    if raw is None:
        return default
    value = int(raw)
    return max(1, min(MAX_LIMIT, value))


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


def join_artists(item: dict) -> str:
    artists = item.get("artists")
    if not isinstance(artists, list):
        return ""
    names: list[str] = []
    for artist in artists:
        if isinstance(artist, dict):
            name = artist.get("name")
            if isinstance(name, str) and name.strip():
                names.append(name.strip())
    return ", ".join(names)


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


def resolve_song_thumbnail(
    ytmusic: YTMusic,
    item: dict,
    album_thumb_map: dict[str, str],
    album_fetch_cache: dict[str, str],
) -> str:
    thumbnail = pick_largest_thumbnail(item.get("thumbnails"))
    if thumbnail:
        return thumbnail

    _, album_id = extract_album_info(item)
    if not album_id:
        return ""

    mapped = album_thumb_map.get(album_id)
    if mapped:
        return mapped

    if album_id in album_fetch_cache:
        return album_fetch_cache[album_id]

    fetched = ""
    try:
        album_data = ytmusic.get_album(album_id)
        if isinstance(album_data, dict):
            fetched = pick_largest_thumbnail(album_data.get("thumbnails"))
    except Exception:
        fetched = ""
    album_fetch_cache[album_id] = fetched
    return fetched


def nested_get(value, *keys):
    current = value
    for key in keys:
        if isinstance(key, int):
            if not isinstance(current, list) or not (0 <= key < len(current)):
                return None
            current = current[key]
        else:
            if not isinstance(current, dict):
                return None
            current = current.get(key)
    return current


def find_chart_shelf_items(raw_charts: dict, target_title: str) -> list:
    sections = nested_get(
        raw_charts,
        "contents",
        "singleColumnBrowseResultsRenderer",
        "tabs",
        0,
        "tabRenderer",
        "content",
        "sectionListRenderer",
        "contents",
    )
    if not isinstance(sections, list):
        return []

    expected = target_title.strip().lower()
    for section in sections:
        shelf = nested_get(section, "musicCarouselShelfRenderer")
        title = nested_get(
            shelf,
            "header",
            "musicCarouselShelfBasicHeaderRenderer",
            "title",
            "runs",
            0,
            "text",
        )
        if isinstance(title, str) and title.strip().lower() == expected:
            contents = shelf.get("contents")
            return contents if isinstance(contents, list) else []
    return []


def map_chart_album_item(item) -> dict | None:
    renderer = nested_get(item, "musicResponsiveListItemRenderer")
    if not isinstance(renderer, dict):
        return None

    browse_id = nested_get(renderer, "navigationEndpoint", "browseEndpoint", "browseId")
    if not isinstance(browse_id, str) or not browse_id.strip():
        return None

    title = nested_get(
        renderer,
        "flexColumns",
        0,
        "musicResponsiveListItemFlexColumnRenderer",
        "text",
        "runs",
        0,
        "text",
    )
    if not isinstance(title, str) or not title.strip():
        return None

    subtitle_runs = nested_get(
        renderer,
        "flexColumns",
        1,
        "musicResponsiveListItemFlexColumnRenderer",
        "text",
        "runs",
    )
    artist_names: list[str] = []
    year = ""
    album_type = "Album"
    seen_bullet = False

    if isinstance(subtitle_runs, list):
        for run in subtitle_runs:
            if not isinstance(run, dict):
                continue
            raw_text = run.get("text")
            if not isinstance(raw_text, str):
                continue
            text = raw_text.strip()
            if not text:
                continue
            if text == "•":
                seen_bullet = True
                continue
            if text in {",", "&"}:
                continue
            nav_browse_id = nested_get(
                run, "navigationEndpoint", "browseEndpoint", "browseId"
            )
            if isinstance(nav_browse_id, str) and nav_browse_id.strip():
                artist_names.append(text)
                continue
            if text in ALBUM_TYPES:
                album_type = text
                continue
            if YEAR_RE.match(text):
                if not year:
                    year = text
                continue
            if not seen_bullet:
                artist_names.append(text)

    thumbnails = nested_get(
        renderer, "thumbnail", "musicThumbnailRenderer", "thumbnail", "thumbnails"
    )
    return {
        "browseId": browse_id.strip(),
        "title": title.strip(),
        "type": album_type,
        "artist": ", ".join(artist_names),
        "year": year,
        "thumbnailUrl": pick_largest_thumbnail(thumbnails),
    }


def map_chart_artist_item(item) -> dict | None:
    renderer = nested_get(item, "musicResponsiveListItemRenderer")
    if not isinstance(renderer, dict):
        return None

    browse_id = nested_get(renderer, "navigationEndpoint", "browseEndpoint", "browseId")
    if not isinstance(browse_id, str):
        return None
    clean_id = browse_id.strip()
    if not clean_id.startswith("UC"):
        return None

    name = nested_get(
        renderer,
        "flexColumns",
        0,
        "musicResponsiveListItemFlexColumnRenderer",
        "text",
        "runs",
        0,
        "text",
    )
    if not isinstance(name, str) or not name.strip():
        return None

    thumbnails = nested_get(
        renderer, "thumbnail", "musicThumbnailRenderer", "thumbnail", "thumbnails"
    )
    return {
        "browseId": clean_id,
        "name": name.strip(),
        "thumbnailUrl": pick_largest_thumbnail(thumbnails),
    }


def map_song_item(
    ytmusic: YTMusic,
    item,
    album_thumb_map: dict[str, str],
    album_fetch_cache: dict[str, str],
) -> dict | None:
    if not isinstance(item, dict):
        return None
    video_id = item.get("videoId")
    title = item.get("title")
    if not isinstance(video_id, str) or not video_id.strip():
        return None
    if not isinstance(title, str) or not title.strip():
        return None

    album_name, album_id = extract_album_info(item)
    thumbnail_url = resolve_song_thumbnail(
        ytmusic, item, album_thumb_map, album_fetch_cache
    )
    return {
        "videoId": video_id.strip(),
        "title": title.strip(),
        "artist": join_artists(item),
        "album": album_name,
        "albumId": album_id,
        "thumbnailUrl": thumbnail_url,
    }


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


def handle_browse(ytmusic: YTMusic, limit: int) -> int:
    # ytmusicapi 1.12.4 get_charts() misparses "Top albums" under "artists" and drops "Top artists".
    raw_charts = ytmusic._send_request(
        "browse",
        {"browseId": "FEmusic_charts", "formData": {"selectedValues": ["US"]}},
    )

    albums: list[dict] = []
    for raw in find_chart_shelf_items(raw_charts, "Top albums"):
        card = map_chart_album_item(raw)
        if card is not None:
            albums.append(card)
            if len(albums) >= limit:
                break

    artists: list[dict] = []
    for raw in find_chart_shelf_items(raw_charts, "Top artists"):
        card = map_chart_artist_item(raw)
        if card is not None:
            artists.append(card)
            if len(artists) >= limit:
                break

    album_thumb_map = {
        album["browseId"]: album["thumbnailUrl"]
        for album in albums
        if album["thumbnailUrl"]
    }
    album_fetch_cache: dict[str, str] = {}

    playlist = ytmusic.get_playlist(TOP_SONGS_PLAYLIST_ID, limit=limit)
    tracks = (
        playlist.get("tracks")
        if isinstance(playlist, dict) and isinstance(playlist.get("tracks"), list)
        else []
    )
    songs = [
        card
        for raw in tracks[:limit]
        if (card := map_song_item(ytmusic, raw, album_thumb_map, album_fetch_cache))
        is not None
    ]

    print(
        json.dumps(
            {"songs": songs, "albums": albums, "artists": artists},
            ensure_ascii=False,
        )
    )
    return 0


def extract_year(raw) -> str:
    if isinstance(raw, bool) or raw is None:
        return ""
    if isinstance(raw, int):
        text = str(raw)
    elif isinstance(raw, str):
        text = raw.strip()
    else:
        return ""
    if not text:
        return ""
    if YEAR_RE.match(text):
        return text
    match = YEAR_EXTRACT_RE.search(text)
    return match.group(1) if match else ""


def handle_album(ytmusic: YTMusic, browse_id: str) -> int:
    if not ALBUM_BROWSE_ID_RE.fullmatch(browse_id):
        print(f"Invalid album browseId: {browse_id}", file=sys.stderr)
        return 2

    try:
        album_data = ytmusic.get_album(browse_id)
    except Exception as exc:
        print(f"Failed to fetch album {browse_id}: {exc}", file=sys.stderr)
        return 1

    if not isinstance(album_data, dict):
        print(f"Unexpected album payload for {browse_id}", file=sys.stderr)
        return 1

    raw_title = album_data.get("title")
    title = raw_title.strip() if isinstance(raw_title, str) else ""
    if not title:
        print(f"Album {browse_id} is missing a title", file=sys.stderr)
        return 1

    artist = join_artists(album_data)
    raw_type = album_data.get("type")
    album_type = (
        raw_type.strip()
        if isinstance(raw_type, str) and raw_type.strip()
        else "Album"
    )
    year = extract_year(album_data.get("year"))
    thumbnail_url = pick_largest_thumbnail(album_data.get("thumbnails"))

    raw_tracks = album_data.get("tracks")
    tracks: list[dict] = []
    if isinstance(raw_tracks, list):
        index = 1
        for track in raw_tracks:
            if not isinstance(track, dict):
                continue
            raw_track_title = track.get("title")
            track_title = (
                raw_track_title.strip() if isinstance(raw_track_title, str) else ""
            )
            if not track_title:
                continue

            raw_track_num = track.get("trackNumber")
            track_number = (
                raw_track_num
                if isinstance(raw_track_num, int)
                and not isinstance(raw_track_num, bool)
                and raw_track_num > 0
                else index
            )
            raw_duration = track.get("duration")
            duration = raw_duration.strip() if isinstance(raw_duration, str) else ""
            raw_video_id = track.get("videoId")
            video_id = raw_video_id.strip() if isinstance(raw_video_id, str) else ""

            tracks.append(
                {
                    "trackNumber": track_number,
                    "title": track_title,
                    "artist": join_artists(track) or artist,
                    "isExplicit": track.get("isExplicit") is True,
                    "duration": duration,
                    "videoId": video_id,
                    "isAvailable": False if track.get("isAvailable") is False else True,
                }
            )
            index += 1

    payload = {
        "browseId": browse_id,
        "title": title,
        "type": album_type,
        "artist": artist,
        "year": year,
        "thumbnailUrl": thumbnail_url,
        "tracks": tracks,
    }
    print(json.dumps(payload, ensure_ascii=False))
    return 0


def print_usage() -> None:
    print(
        "Usage: ytmusic.py <song <query> | browse [limit] | album <browseId>>",
        file=sys.stderr,
    )


def main(argv: list[str] | None = None) -> int:
    configure_utf8_streams()
    args = sys.argv[1:] if argv is None else argv
    if not args:
        print_usage()
        return 2

    command = args[0]
    if command == "song":
        if len(args) < 2:
            print_usage()
            return 2
        return handle_song(YTMusic(), args[1])

    if command == "browse":
        try:
            limit = clamp_limit(args[1] if len(args) >= 2 else None)
        except ValueError:
            print_usage()
            return 2
        return handle_browse(YTMusic(), limit)

    if command == "album":
        if len(args) < 2:
            print_usage()
            return 2
        browse_id = args[1]
        if not ALBUM_BROWSE_ID_RE.fullmatch(browse_id):
            print(f"Invalid album browseId: {browse_id}", file=sys.stderr)
            return 2
        return handle_album(YTMusic(), browse_id)

    print_usage()
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
