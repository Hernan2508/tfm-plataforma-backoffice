const paths = {
  undo: "M9 5l-5 5 5 5 M4 10h10a6 6 0 0 1 0 12",
  redo: "M15 5l5 5-5 5 M20 10h-10a6 6 0 0 0 0 12",
  monitor: "M3 4h18v13H3z M8 21h8 M12 17v4",
  phone: "M7 2h10v20H7z M11 18h2",
  search: "M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14 M15 15l6 6",
  star: "M12 3l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z",
  matrix: "M3 3h18v18H3z M3 9h18 M9 3v18 M15 9v12 M9 15h12",
  layers: "M12 3L2 8l10 5 10-5-10-5z M2 12l10 5 10-5 M2 16l10 5 10-5",
  help: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M9.5 9a2.5 2.5 0 0 1 5 0c0 2-2.5 2-2.5 4 M12 16h.01",
  trash: "M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7",
  edit: "M4 16l-1 5 5-1L20 8l-4-4L4 16z M13 7l4 4 M3 21l5-1",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12 M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6",
  check: "M5 12l4 4L19 6",
  file: "M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8 M8 17h6",
  filter: "M3 4h18l-7 8v7l-4 2V12z",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M12 7v5l3 2",
  calendar: "M3 5h18v16H3z M3 10h18 M7 3v4 M17 3v4 M7 14h2 M15 14h2",
  sidebarCollapse: "M2 4h20v16H2z M7 4v16 M13 9l-3 3 3 3 M18 9l-3 3 3 3",
  sidebarExpand: "M2 4h20v16H2z M7 4v16 M10 9l3 3-3 3 M15 9l3 3-3 3",
  settings: "M4 7h16 M4 17h16 M8 4v6 M16 14v6",
  flow: "M4 4h6v6H4z M14 14h6v6h-6z M7 10v7h7 M14 7h6 M17 4l3 3-3 3",
  chart: "M4 3v18h17 M8 16v-4 M13 16V8 M18 16V5",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2",
  moon: "M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z",
  chevron: "M8 10l4 4 4-4",
  home: "M3 10l9-7 9 7 M5 9v12h5v-7h4v7h5V9",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M4 21v-2a8 8 0 0 1 16 0v2",
  users:
    "M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M2 21v-2a7 7 0 0 1 14 0v2 M17 4a4 4 0 0 1 0 8 M18 15a5 5 0 0 1 4 5",
  shield: "M12 3l8 3v6c0 5-8 9-8 9s-8-4-8-9V6z M8 12l3 3 5-6",
  catalog: "M3 4h7v7H3z M14 4h7v7h-7z M3 15h7v6H3z M14 15h7v6h-7z",
  audit: "M6 3h12v18H6z M9 7h6 M9 11h6 M9 15h4",
  bell: "M5 17h14l-2-3V9a5 5 0 0 0-10 0v5z M10 21h4 M12 2v2",
  close: "M6 6l12 12 M18 6L6 18",
  menu: "M4 6h16 M4 12h16 M4 18h16",
  logout: "M10 4H4v16h6 M10 12h11 M17 8l4 4-4 4",
  arrow: "M4 12h16 M14 6l6 6-6 6",
  download: "M12 3v12 M7 10l5 5 5-5 M4 16v5h16v-5",
  upload: "M12 15V3 M7 8l5-5 5 5 M4 16v5h16v-5",
  mail: "M3 5h18v14H3z M3 6l9 7 9-7",
  lock: "M6 10h12v11H6z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3",
};
export type IconName = keyof typeof paths;

export function UiIcon({ name }: { name: IconName }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
