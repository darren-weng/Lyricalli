import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getArtist,
  isValidArtistBrowseId,
  parseArtistDiscography,
} from "../artist";

const LAUFEY_ID = "1504424880";
const KENDRICK_ID = "368183298";

function createMockFetch(
  responder: (url: string) => Promise<Response>
): typeof fetch {
  return async (input) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    return responder(url);
  };
}

test("isValidArtistBrowseId accepts numeric Apple IDs and rejects malformed values", () => {
  assert.equal(isValidArtistBrowseId(LAUFEY_ID), true);
  assert.equal(isValidArtistBrowseId("0"), true);
  assert.equal(isValidArtistBrowseId("UCArtist123"), false);
  assert.equal(isValidArtistBrowseId("1504424880/../../etc"), false);
  assert.equal(isValidArtistBrowseId("1504424880\n"), false);
  assert.equal(isValidArtistBrowseId(""), false);
});

test("parseArtistDiscography filters singles, EPs, and foreign artists, deduplicates editions, and sorts newest first", () => {
  const raw = {
    results: [
      {
        wrapperType: "artist",
        artistId: Number(LAUFEY_ID),
        artistName: "Laufey",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1001,
        artistId: Number(LAUFEY_ID),
        collectionName: "A Matter of Time: The Final Hour",
        collectionExplicitness: "cleaned",
        trackCount: 14,
        releaseDate: "2026-04-09T07:00:00Z",
        artworkUrl100:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/11/100x100bb.jpg",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1002,
        artistId: LAUFEY_ID,
        collectionName: "A Matter of Time:\u00A0The Final Hour",
        collectionExplicitness: "explicit",
        trackCount: 14,
        releaseDate: "2026-04-10T07:00:00Z",
        artworkUrl100:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/12/100x100bb.jpg",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1003,
        artistId: Number(LAUFEY_ID),
        collectionName: "Typical of Me EP",
        trackCount: 7,
        releaseDate: "2021-04-30T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1012,
        artistId: Number(LAUFEY_ID),
        collectionName: "Typical of Me EP (Instrumental)",
        trackCount: 7,
        releaseDate: "2021-05-07T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1004,
        artistId: Number(LAUFEY_ID),
        collectionName: "Espresso EP",
        trackCount: 6,
        releaseDate: "2024-06-01T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1005,
        artistId: Number(LAUFEY_ID),
        collectionName: "From The Start - Single",
        trackCount: 1,
        releaseDate: "2023-05-11T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1006,
        artistId: Number(LAUFEY_ID),
        collectionName: "Night Light - EP",
        trackCount: 4,
        releaseDate: "2022-05-01T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1007,
        artistId: 999999,
        collectionName: "Someone Else's Album",
        trackCount: 12,
        releaseDate: "2025-01-01T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Single",
        collectionId: 1008,
        artistId: Number(LAUFEY_ID),
        collectionName: "Not an Album Type",
        trackCount: 1,
        releaseDate: "2025-01-01T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1009,
        artistId: Number(LAUFEY_ID),
        collectionName: "Bewitched: The Goddess Edition",
        collectionExplicitness: "notExplicit",
        trackCount: 18,
        releaseDate: "2024-04-26T07:00:00Z",
        artworkUrl100:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/13/100x100bb.jpg",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1013,
        artistId: Number(LAUFEY_ID),
        collectionName: "Bewitched (Instrumental)",
        trackCount: 14,
        releaseDate: "2023-09-08T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1014,
        artistId: Number(LAUFEY_ID),
        collectionName: "Bewitched (Instrumentals)",
        trackCount: 14,
        releaseDate: "2023-09-08T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1015,
        artistId: Number(LAUFEY_ID),
        collectionName: "Bewitched (Instrumental Edition)",
        trackCount: 14,
        releaseDate: "2023-09-08T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1016,
        artistId: Number(LAUFEY_ID),
        collectionName: "Bewitched [Instrumental Version]",
        trackCount: 14,
        releaseDate: "2023-09-08T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1017,
        artistId: Number(LAUFEY_ID),
        collectionName: "Bewitched - Instrumental",
        trackCount: 14,
        releaseDate: "2023-09-08T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1018,
        artistId: Number(LAUFEY_ID),
        collectionName: "Bewitched (Deluxe Edition)",
        trackCount: 18,
        releaseDate: "2024-04-20T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1019,
        artistId: Number(LAUFEY_ID),
        collectionName: "Bewitched (Standard Edition)",
        trackCount: 14,
        releaseDate: "2024-04-19T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1020,
        artistId: Number(LAUFEY_ID),
        collectionName: "Instrumental Love",
        trackCount: 10,
        releaseDate: "2023-01-01T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1010,
        artistId: Number(LAUFEY_ID),
        collectionName: "Beta Archive",
        releaseDate: "invalid-date",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 1011,
        artistId: Number(LAUFEY_ID),
        collectionName: "Alpha Archive",
      },
    ],
  };

  assert.deepEqual(parseArtistDiscography(raw, LAUFEY_ID), {
    browseId: LAUFEY_ID,
    name: "Laufey",
    albums: [
      {
        browseId: "1002",
        title: "A Matter of Time:\u00A0The Final Hour",
        year: "2026",
        thumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/12/544x544bb.jpg",
        fallbackThumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/12/100x100bb.jpg",
      },
      {
        browseId: "1009",
        title: "Bewitched: The Goddess Edition",
        year: "2024",
        thumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/13/544x544bb.jpg",
        fallbackThumbnailUrl:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/13/100x100bb.jpg",
      },
      {
        browseId: "1018",
        title: "Bewitched (Deluxe Edition)",
        year: "2024",
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
      {
        browseId: "1020",
        title: "Instrumental Love",
        year: "2023",
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
      {
        browseId: "1011",
        title: "Alpha Archive",
        year: null,
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
      {
        browseId: "1010",
        title: "Beta Archive",
        year: null,
        thumbnailUrl: "",
        fallbackThumbnailUrl: "",
      },
    ],
  });
});

test("parseArtistDiscography breaks same-date explicit ties by higher trackCount and normalizes curly apostrophes", () => {
  const raw = {
    results: [
      {
        wrapperType: "artist",
        artistId: Number(KENDRICK_ID),
        artistName: "Kendrick Lamar",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 2001,
        artistId: Number(KENDRICK_ID),
        collectionName: "Mr. Morale & The Big Steppers",
        collectionExplicitness: "explicit",
        trackCount: 18,
        releaseDate: "2022-05-13T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 2002,
        artistId: Number(KENDRICK_ID),
        collectionName: "Mr. Morale & The Big Steppers",
        collectionExplicitness: "explicit",
        trackCount: 19,
        releaseDate: "2022-05-13T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 2003,
        artistId: Number(KENDRICK_ID),
        collectionName: "Short n\u2019 Sweet",
        collectionExplicitness: "cleaned",
        trackCount: 12,
        releaseDate: "2024-08-23T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 2004,
        artistId: Number(KENDRICK_ID),
        collectionName: "Short n' Sweet",
        collectionExplicitness: "explicit",
        trackCount: 12,
        releaseDate: "2024-08-23T07:00:00Z",
      },
    ],
  };

  assert.deepEqual(
    parseArtistDiscography(raw, KENDRICK_ID).albums.map((a) => a.browseId),
    ["2004", "2002"]
  );
});

test("parseArtistDiscography collapses edition suffixes while preferring non-video, explicit, higher trackCount, shorter title, and later date", () => {
  const raw = {
    results: [
      {
        wrapperType: "artist",
        artistId: Number(KENDRICK_ID),
        artistName: "Test Artist",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 4001,
        artistId: Number(KENDRICK_ID),
        collectionName:
          "you seem pretty sad for a girl so in love (with a bonus track)",
        collectionExplicitness: "explicit",
        trackCount: 14,
        releaseDate: "2025-02-01T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 4002,
        artistId: Number(KENDRICK_ID),
        collectionName: "you seem pretty sad for a girl so in love",
        collectionExplicitness: "explicit",
        trackCount: 14,
        releaseDate: "2025-02-01T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 4003,
        artistId: Number(KENDRICK_ID),
        collectionName: "GUTS",
        collectionExplicitness: "explicit",
        trackCount: 12,
        releaseDate: "2023-09-08T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 4004,
        artistId: Number(KENDRICK_ID),
        collectionName: "GUTS (spilled)",
        collectionExplicitness: "explicit",
        trackCount: 20,
        releaseDate: "2024-03-22T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 4005,
        artistId: Number(KENDRICK_ID),
        collectionName: "SOUR (Video Version)",
        collectionExplicitness: "explicit",
        trackCount: 15,
        releaseDate: "2021-05-21T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 4006,
        artistId: Number(KENDRICK_ID),
        collectionName: "SOUR",
        collectionExplicitness: "explicit",
        trackCount: 11,
        releaseDate: "2021-05-21T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 4007,
        artistId: Number(KENDRICK_ID),
        collectionName: "DAMN. COLLECTORS EDITION.",
        collectionExplicitness: "explicit",
        trackCount: 15,
        releaseDate: "2017-12-08T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 4008,
        artistId: Number(KENDRICK_ID),
        collectionName: "DAMN.",
        collectionExplicitness: "explicit",
        trackCount: 15,
        releaseDate: "2017-04-14T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 4009,
        artistId: Number(KENDRICK_ID),
        collectionName: "emails i can't send fwd:",
        collectionExplicitness: "explicit",
        trackCount: 17,
        releaseDate: "2023-03-17T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 4010,
        artistId: Number(KENDRICK_ID),
        collectionName: "emails i can't send fwd:",
        collectionExplicitness: "cleaned",
        trackCount: 17,
        releaseDate: "2022-07-15T07:00:00Z",
      },
    ],
  };

  assert.deepEqual(
    parseArtistDiscography(raw, KENDRICK_ID).albums.map((a) => ({
      browseId: a.browseId,
      title: a.title,
      year: a.year,
    })),
    [
      {
        browseId: "4002",
        title: "you seem pretty sad for a girl so in love",
        year: "2025",
      },
      {
        browseId: "4004",
        title: "GUTS (spilled)",
        year: "2024",
      },
      {
        browseId: "4009",
        title: "emails i can't send fwd:",
        year: "2023",
      },
      {
        browseId: "4006",
        title: "SOUR",
        year: "2021",
      },
      {
        browseId: "4008",
        title: "DAMN.",
        year: "2017",
      },
    ]
  );
});

test("parseArtistDiscography keeps distinct editions and releases more than 18 months apart", () => {
  const raw = {
    results: [
      {
        wrapperType: "artist",
        artistId: Number(LAUFEY_ID),
        artistName: "Guard Artist",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 5001,
        artistId: Number(LAUFEY_ID),
        collectionName: "Vol. 1",
        releaseDate: "2024-01-01T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 5002,
        artistId: Number(LAUFEY_ID),
        collectionName: "Vol. 2",
        releaseDate: "2024-02-01T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 5003,
        artistId: Number(LAUFEY_ID),
        collectionName: "Album",
        releaseDate: "2024-03-01T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 5004,
        artistId: Number(LAUFEY_ID),
        collectionName: "Album (Live)",
        releaseDate: "2024-03-10T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 5005,
        artistId: Number(LAUFEY_ID),
        collectionName: "Album (Taylor's Version)",
        releaseDate: "2024-03-20T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 5006,
        artistId: Number(LAUFEY_ID),
        collectionName: "A Night At The Symphony",
        releaseDate: "2023-03-02T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 5007,
        artistId: Number(LAUFEY_ID),
        collectionName: "A Night At The Symphony: Live at the Hollywood Bowl",
        releaseDate: "2023-12-06T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 5008,
        artistId: Number(LAUFEY_ID),
        collectionName: "Self Titled",
        releaseDate: "2020-01-01T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 5009,
        artistId: Number(LAUFEY_ID),
        collectionName: "Self Titled",
        releaseDate: "2023-01-01T07:00:00Z",
      },
    ],
  };

  assert.deepEqual(
    parseArtistDiscography(raw, LAUFEY_ID).albums.map((a) => ({
      browseId: a.browseId,
      title: a.title,
      year: a.year,
    })),
    [
      { browseId: "5005", title: "Album (Taylor's Version)", year: "2024" },
      { browseId: "5004", title: "Album (Live)", year: "2024" },
      { browseId: "5003", title: "Album", year: "2024" },
      { browseId: "5002", title: "Vol. 2", year: "2024" },
      { browseId: "5001", title: "Vol. 1", year: "2024" },
      {
        browseId: "5007",
        title: "A Night At The Symphony: Live at the Hollywood Bowl",
        year: "2023",
      },
      { browseId: "5006", title: "A Night At The Symphony", year: "2023" },
      { browseId: "5009", title: "Self Titled", year: "2023" },
      { browseId: "5008", title: "Self Titled", year: "2020" },
    ]
  );
});

test("parseArtistDiscography collapses stacked suffixes and leaves sole parenthetical titles intact", () => {
  const raw = {
    results: [
      {
        wrapperType: "artist",
        artistId: Number(LAUFEY_ID),
        artistName: "Suffix Artist",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 6001,
        artistId: Number(LAUFEY_ID),
        collectionName: "Album",
        trackCount: 10,
        releaseDate: "2024-05-01T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 6002,
        artistId: Number(LAUFEY_ID),
        collectionName: "Album (Deluxe) (Bonus)",
        trackCount: 14,
        releaseDate: "2024-05-02T07:00:00Z",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 6003,
        artistId: Number(LAUFEY_ID),
        collectionName: "(Deluxe)",
        trackCount: 8,
        releaseDate: "2024-06-01T07:00:00Z",
      },
    ],
  };

  assert.deepEqual(
    parseArtistDiscography(raw, LAUFEY_ID).albums.map((a) => ({
      browseId: a.browseId,
      title: a.title,
      year: a.year,
    })),
    [
      { browseId: "6003", title: "(Deluxe)", year: "2024" },
      { browseId: "6002", title: "Album (Deluxe) (Bonus)", year: "2024" },
    ]
  );
});

test("parseArtistDiscography rejects malformed or mismatched artist payloads", () => {
  assert.throws(
    () => parseArtistDiscography(null, LAUFEY_ID),
    /unexpected artist payload/
  );
  assert.throws(
    () => parseArtistDiscography({}, LAUFEY_ID),
    /unexpected artist payload/
  );
  assert.throws(
    () => parseArtistDiscography({ results: [] }, LAUFEY_ID),
    /unexpected artist payload/
  );
  assert.throws(
    () =>
      parseArtistDiscography(
        {
          results: [
            {
              wrapperType: "artist",
              artistId: 999999,
              artistName: "Wrong Artist",
            },
          ],
        },
        LAUFEY_ID
      ),
    /unexpected artist payload/
  );
  assert.throws(
    () =>
      parseArtistDiscography(
        {
          results: [
            {
              wrapperType: "artist",
              artistId: Number(LAUFEY_ID),
              artistName: "   ",
            },
          ],
        },
        LAUFEY_ID
      ),
    /unexpected artist payload/
  );
});

test("getArtist rejects invalid browseId before calling fetchImpl", async () => {
  let called = false;
  await assert.rejects(
    getArtist("BAD_ID", {
      fetchImpl: createMockFetch(async () => {
        called = true;
        return new Response("{}");
      }),
    }),
    /Invalid artist browseId: BAD_ID/
  );
  assert.equal(called, false);
});

test("getArtist resolves image fallback chain: photo -> albumCover -> none", async () => {
  const lookupPayload = {
    results: [
      {
        wrapperType: "artist",
        artistId: Number(LAUFEY_ID),
        artistName: "Laufey",
      },
      {
        wrapperType: "collection",
        collectionType: "Album",
        collectionId: 3001,
        artistId: Number(LAUFEY_ID),
        collectionName: "Newer Album",
        releaseDate: "2025-05-01T07:00:00Z",
        artworkUrl100:
          "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/new/100x100bb.jpg",
      },
    ],
  };

  const withPortrait = await getArtist(LAUFEY_ID, {
    fetchImpl: createMockFetch(async (url) => {
      if (url.includes("itunes.apple.com/lookup")) {
        return new Response(JSON.stringify(lookupPayload), { status: 200 });
      }
      return new Response(
        '<meta property="og:image" content="https://is1-ssl.mzstatic.com/image/thumb/Features/v4/p/1200x630cw.png" />',
        { status: 200 }
      );
    }),
  });
  assert.deepEqual(withPortrait.image, {
    kind: "photo",
    url: "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/p/544x544cc.jpg",
    fallbackUrl:
      "https://is1-ssl.mzstatic.com/image/thumb/Features/v4/p/544x544bb.jpg",
  });

  const withPortraitFailure = await getArtist(LAUFEY_ID, {
    fetchImpl: createMockFetch(async (url) => {
      if (url.includes("itunes.apple.com/lookup")) {
        return new Response(JSON.stringify(lookupPayload), { status: 200 });
      }
      return new Response("upstream error", { status: 503 });
    }),
  });
  assert.deepEqual(withPortraitFailure.image, {
    kind: "albumCover",
    url: "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/new/544x544bb.jpg",
    fallbackUrl:
      "https://is1-ssl.mzstatic.com/image/thumb/Music/v4/new/100x100bb.jpg",
  });

  const withNoArt = await getArtist(LAUFEY_ID, {
    fetchImpl: createMockFetch(async (url) => {
      if (url.includes("itunes.apple.com/lookup")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                wrapperType: "artist",
                artistId: Number(LAUFEY_ID),
                artistName: "Laufey",
              },
            ],
          }),
          { status: 200 }
        );
      }
      throw new Error("network timeout");
    }),
  });
  assert.deepEqual(withNoArt.image, { kind: "none" });
});

test("getArtist rejects when the iTunes lookup returns a non-OK status", async () => {
  await assert.rejects(
    getArtist(LAUFEY_ID, {
      fetchImpl: createMockFetch(async (url) => {
        if (url.includes("itunes.apple.com/lookup")) {
          return new Response("bad gateway", { status: 502 });
        }
        return new Response("", { status: 200 });
      }),
    }),
    /HTTP 502/
  );
});

test("getArtist passes sanitized artistLinkUrl to portrait fetch and falls back when unsafe", async () => {
  const seenUrls: string[] = [];
  const withSafeLink = await getArtist(LAUFEY_ID, {
    fetchImpl: createMockFetch(async (url) => {
      seenUrls.push(url);
      if (url.includes("itunes.apple.com/lookup")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                wrapperType: "artist",
                artistId: Number(LAUFEY_ID),
                artistName: "Laufey",
                artistLinkUrl: `https://music.apple.com/us/artist/laufey/${LAUFEY_ID}?uo=4`,
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("<html><head></head></html>", { status: 200 });
    }),
  });
  assert.equal(withSafeLink.image.kind, "none");
  assert.equal(
    seenUrls[1],
    `https://music.apple.com/us/artist/laufey/${LAUFEY_ID}`
  );

  const unsafeSeen: string[] = [];
  await getArtist(KENDRICK_ID, {
    fetchImpl: createMockFetch(async (url) => {
      unsafeSeen.push(url);
      if (url.includes("itunes.apple.com/lookup")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                wrapperType: "artist",
                artistId: Number(KENDRICK_ID),
                artistName: "Kendrick Lamar",
                artistLinkUrl: "https://evil.example/us/artist/kendrick/1",
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("<html><head></head></html>", { status: 200 });
    }),
  });
  assert.equal(
    unsafeSeen[1],
    `https://music.apple.com/us/artist/${KENDRICK_ID}`
  );
});
