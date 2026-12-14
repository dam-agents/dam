export function RestrictedAgentPoints({
  points,
}: {
  points: readonly string[];
}) {
  return (
    <ul className="mt-2 flex list-disc flex-col gap-1 pl-5">
      {points.map((point) => (
        <li key={point}>{point}</li>
      ))}
    </ul>
  );
}
