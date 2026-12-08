export function AccessIcon({
  kind,
}: {
  kind: "login" | "mail" | "key" | "user" | "back";
}) {
  const paths = {
    login: "M14 4h5v16h-5 M3 12h12 M10 7l5 5-5 5",
    mail: "M3 5h18v14H3z M3 6l9 7 9-7",
    key: "M14 9a5 5 0 1 0-2 4l7 7 3-3-2-2 1-1-3-3 M6 7h.01",
    user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M4 21v-2a8 8 0 0 1 16 0v2",
    back: "M19 12H5 M11 6l-6 6 6 6",
  };

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[kind]} />
    </svg>
  );
}
