declare module "ejs" {
  export interface Options {
    cache?: boolean;
    filename?: string;
  }

  export function renderFile(
    path: string,
    data: object,
    options?: Options
  ): Promise<string>;

  const ejs: {
    renderFile: typeof renderFile;
  };
  export default ejs;
}
