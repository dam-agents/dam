export const MARKDOWN_CSS = `
  :root { color-scheme: light dark; }
  body { max-width: 760px; margin: 0 auto; padding: 32px 20px 64px; font: 15px/1.65 system-ui, -apple-system, sans-serif; background: light-dark(#fff, #161616); color: light-dark(#121619, #fafaf9); }
  h1, h2, h3 { line-height: 1.3; margin: 1.4em 0 0.5em; } h1:first-child { margin-top: 0; }
  p, ul, ol, blockquote, pre, table { margin: 0 0 1em; }
  code { font-family: ui-monospace, monospace; font-size: 0.9em; background: light-dark(#f2f4f8, #262626); border-radius: 4px; padding: 1px 5px; }
  pre { background: light-dark(#f2f4f8, #262626); border-radius: 8px; padding: 14px; overflow-x: auto; } pre code { background: none; padding: 0; }
  blockquote { border-left: 3px solid light-dark(#dde1e6, #393939); padding-left: 14px; color: light-dark(#57534e, #a8a29e); }
  a { color: light-dark(#0f62fe, #4589ff); }
  table { border-collapse: collapse; } th, td { border: 1px solid light-dark(#dde1e6, #393939); padding: 6px 10px; text-align: left; }
  img { max-width: 100%; }
`;
