import { DatePicker } from "antd";
import type { DateRange } from "../finance";

export function FinanceDates({ value, onChange }: { value: DateRange; onChange: (range: DateRange) => void }) {
  return <div className="finance-dates">
    <DatePicker aria-label="开始日期" placeholder="开始日期" value={value?.[0] ?? null}
      onChange={date => onChange([date, value?.[1] ?? null])} />
    <DatePicker aria-label="结束日期" placeholder="结束日期" value={value?.[1] ?? null}
      onChange={date => onChange([value?.[0] ?? null, date])} />
  </div>;
}
