/** Inter's tabular hyphen is unusually wide. Only align the sequence number. */
export function Identifier({ value }: { value: string }) {
  const start = value.lastIndexOf("-") + 1;
  return (
    <>
      {value.slice(0, start)}
      <span style={{ fontVariantNumeric: "tabular-nums" }}>{value.slice(start)}</span>
    </>
  );
}
