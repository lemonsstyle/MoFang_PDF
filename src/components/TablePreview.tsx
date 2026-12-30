import type { ExtractedTable } from "../engine/tableExtract";

export function TablePreview({ table, maxRows = 8 }: { table: ExtractedTable; maxRows?: number }) {
  const rows = table.rows.slice(0, maxRows);
  const remaining = table.rows.length - rows.length;
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-paper">
      <div className="max-h-64 overflow-auto">
        <table className="w-full border-collapse text-left text-[0.74rem]">
          <tbody>
            {rows.map((row, ri) => (
              <tr key={ri} className={ri === 0 ? "bg-paper2" : ri % 2 === 1 ? "bg-panel" : ""}>
                {row.map((cell, ci) => (
                  <td
                    key={ci}
                    className={
                      ri === 0
                        ? "border-b border-line px-2.5 py-1.5 font-semibold text-ink whitespace-nowrap"
                        : "border-b border-line/60 px-2.5 py-1.5 text-ink2 whitespace-nowrap"
                    }
                  >
                    {cell || <span className="text-faint">—</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {remaining > 0 ? (
        <div className="border-t border-line px-2.5 py-1 text-[0.68rem] text-muted">
          还有 {remaining} 行未在预览中显示
        </div>
      ) : null}
    </div>
  );
}
