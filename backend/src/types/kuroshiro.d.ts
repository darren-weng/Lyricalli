declare module "kuroshiro" {
  export interface ConvertOptions {
    to?: "hiragana" | "katakana" | "romaji";
    mode?: "normal" | "spaced" | "okurigana" | "furigana";
    romajiSystem?: "nippon" | "passport" | "hepburn";
    delimiter_start?: string;
    delimiter_end?: string;
  }

  export class KuroshiroUtil {
    static isHiragana(ch: string): boolean;
    static isKatakana(ch: string): boolean;
    static isKana(ch: string): boolean;
    static isKanji(ch: string): boolean;
    static isJapanese(str: string): boolean;
    static hasHiragana(str: string): boolean;
    static hasKatakana(str: string): boolean;
    static hasKana(str: string): boolean;
    static hasKanji(str: string): boolean;
    static hasJapanese(str: string): boolean;
    static kanaToHiragna(str: string): string;
    static kanaToKatakana(str: string): string;
    static kanaToRomaji(str: string, system?: string): string;
  }

  export default class Kuroshiro {
    static Util: typeof KuroshiroUtil;
    constructor();
    init(analyzer: unknown): Promise<void>;
    convert(str: string, options?: ConvertOptions): Promise<string>;
  }
}

declare module "kuroshiro-analyzer-kuromoji" {
  export default class KuromojiAnalyzer {
    constructor(options?: { dictPath?: string });
    init(): Promise<void>;
    parse(str: string): Promise<any[]>;
  }
}
