import { Alert, Button, Card, DatePicker, Empty, Modal, Segmented, Select, Skeleton, Space, Statistic, Table, Tabs, Typography } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { useAuth } from "../auth";
import { financeError, yuan } from "../finance";

type Unit = "month" | "year";
type Kind = "expense" | "income" | "assets";
type CashPoint = { period: string; amount: number };
type AssetPoint = {
  period: string; asOf: string; balance: number; principal: number; interest: number;
  principalGrowth: number | null; interestGrowth: number | null;
};
type Point = CashPoint | AssetPoint;
type Metric = "balance" | "principalGrowth" | "interestGrowth";
type AmountMetric = "balance" | "principal" | "interest";
type BreakdownRow = { name: string; amount: number; share: number | null };
type Person = BreakdownRow & { id: number; categories: BreakdownRow[] };
type Breakdown = { total: number; users: Person[] };
const titles = { expense: "支出报表", income: "收入报表", assets: "储蓄与理财报表" };
const metrics = { balance: "期末资产结余", principalGrowth: "本金增长率", interestGrowth: "利息增长率" };
const percent = (value: number | null) => value === null ? "—" : `${value.toFixed(2)}%`;

function Trend({ points, format, label, onSelect }: {
  points: { period: string; value: number | null }[]; format: (value: number) => string; label: string;
  onSelect: (period: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!container.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  const values = points.flatMap(point => point.value === null ? [] : [point.value]);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values) || (low === 0 ? 1 : 0);
  const left = Math.min(110, Math.max(64, width * 0.23));
  const plotWidth = Math.max(1, width - left - 25);
  const x = (index: number) => left + (points.length === 1 ? plotWidth / 2 : index * plotWidth / Math.max(1, points.length - 1));
  const y = (value: number) => 184 - (value - low) / (high - low) * 164;
  const path = points.map(({ value }, index) => value === null ? "" :
    `${index === 0 || points[index - 1].value === null ? "M" : "L"}${x(index)},${y(value)}`).join(" ");
  const tickStep = Math.max(1, Math.ceil((points.length - 1) / Math.max(1, Math.floor(plotWidth / 77))));
  const ticks = [...new Set([0, ...points.flatMap((_, i) => i > 0 && i < points.length - 1 && i % tickStep === 0 &&
    x(points.length - 1) - x(i) >= 60 ? [i] : []), points.length - 1])];
  const axisLabel = (value: number) => Math.abs(value) >= 1000000
    ? (value / 10000).toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + (format(0).endsWith("%") ? "万%" : "万元")
    : format(value);
  return <div ref={container} className="report-trend">
    {!values.length ? <Empty description="暂无可比较的数据" /> : width > 0 &&
      <svg width={width} height={222} role="group" aria-label={label}>
        {[0, 1, 2, 3].map(i => {
          const value = low + (high - low) * i / 3;
          return <g key={i}><line x1={left} x2={left + plotWidth} y1={y(value)} y2={y(value)} />
            <text x={left - 8} y={y(value) + 4} textAnchor="end">{axisLabel(value)}</text></g>;
        })}
        <path d={path} fill="none" stroke="var(--theme-accent)" strokeWidth={2} />
        {points.map(({ value, period }, i) => value !== null &&
          <g key={period} role="button" tabIndex={0} className="report-point"
            aria-label={`${period} · ${format(value)}，查看人员构成`}
            onClick={() => onSelect(period)} onKeyDown={event => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelect(period);
              }
            }}>
            <title>{period} · {format(value)}</title>
            <circle cx={x(i)} cy={y(value)} r={Math.min(16, Math.max(5, plotWidth / Math.max(2, points.length - 1) / 2))} fill="transparent" />
            <circle className="report-dot" cx={x(i)} cy={y(value)} r={points.length > 40 ? 2 : 4} fill="var(--theme-accent)" />
          </g>)}
        {ticks.map(i => <text key={i} x={x(i)} y={210} textAnchor={i === points.length - 1 ? "end" : "middle"}>{points[i]?.period}</text>)}
      </svg>}
  </div>;
}

export function ReportsPage() {
  const { user } = useAuth();
  const admin = user?.role === "SUPER_ADMIN";
  const [users, setUsers] = useState<{ id: number; username: string }[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [kind, setKind] = useState<Kind>("expense");
  const [unit, setUnit] = useState<Unit>("month");
  const [start, setStart] = useState<Dayjs | null>(() => dayjs().startOf("year"));
  const [end, setEnd] = useState<Dayjs | null>(() => dayjs());
  const [metric, setMetric] = useState<Metric>("balance");
  const [rows, setRows] = useState<Point[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [usersError, setUsersError] = useState("");
  const [selection, setSelection] = useState<{ period: string; metric: AmountMetric }>();
  const [breakdown, setBreakdown] = useState<Breakdown>();
  const [person, setPerson] = useState<Person>();
  const [breakdownError, setBreakdownError] = useState("");
  const format = unit === "month" ? "YYYY-MM" : "YYYY";
  const startKey = start?.format(format);
  const endKey = end?.format(format);
  const userKey = admin && selected.length ? selected.join(",") : undefined;

  useEffect(() => {
    if (!admin) return;
    const controller = new AbortController();
    void api.get<typeof users>("/reports/users", { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setUsers(data); })
      .catch(error => { if (!controller.signal.aborted) setUsersError(financeError(error)); });
    return () => controller.abort();
  }, [admin]);

  useEffect(() => {
    const controller = new AbortController();
    setSelection(undefined);
    setRows([]);
    setError("");
    if (!startKey || !endKey || startKey > endKey) {
      setError("请选择有效的开始和结束年月");
      setLoading(false);
      return;
    }
    setLoading(true);
    void api.get<Point[]>(`/reports/${kind}`, { signal: controller.signal,
      params: { unit, start: startKey, end: endKey, users: userKey } })
      .then(({ data }) => { if (!controller.signal.aborted) setRows(data); })
      .catch(error => { if (!controller.signal.aborted) setError(financeError(error)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [kind, unit, startKey, endKey, userKey]);

  useEffect(() => {
    if (!selection) return;
    const controller = new AbortController();
    void api.get<Breakdown>(`/reports/${kind}/breakdown`, { signal: controller.signal,
      params: { unit, period: selection.period, metric: selection.metric, users: userKey } })
      .then(({ data }) => { if (!controller.signal.aborted) setBreakdown(data); })
      .catch(error => { if (!controller.signal.aborted) setBreakdownError(financeError(error)); });
    return () => controller.abort();
  }, [kind, unit, selection, userKey]);

  function openBreakdown(period: string, amountMetric: AmountMetric = "balance") {
    setBreakdown(undefined);
    setPerson(undefined);
    setBreakdownError("");
    setSelection({ period, metric: amountMetric });
  }
  function amountLink(value: number, period: string, amountMetric?: AmountMetric) {
    return <Button type="link" className="report-amount" onClick={() => openBreakdown(period, amountMetric)}>{yuan(value)}</Button>;
  }

  const amountLabel = kind === "expense" ? "支出总额" : "收入总额";
  const assetRows = rows.filter((row): row is AssetPoint => "balance" in row);
  const cashRows = rows.filter((row): row is CashPoint => "amount" in row);
  const last = assetRows[assetRows.length - 1];
  const chartLabel = kind === "assets" ? metrics[metric] : amountLabel;
  const chartPoints = kind === "assets" ? assetRows.map(row => ({ period: row.period, value: row[metric] })) :
    cashRows.map(row => ({ period: row.period, value: row.amount }));
  const chartMetric = kind !== "assets" || metric === "balance" ? "balance" : metric === "principalGrowth" ? "principal" : "interest";
  const breakdownLabel = kind !== "assets" ? amountLabel : selection?.metric === "principal" ? "期末本金" :
    selection?.metric === "interest" ? "本期实收利息" : "期末资产结余";

  return <Card className="page-card finance-page">
    <Typography.Title level={3}>报表</Typography.Title>
    <Tabs activeKey={kind} items={Object.entries(titles).map(([key, label]) => ({ key, label }))}
      onChange={key => setKind(key as Kind)} />
    <div className="finance-filters">
      <Segmented<Unit> value={unit} onChange={setUnit} options={[{ label: "按月", value: "month" }, { label: "按年", value: "year" }]} />
      <div className="finance-dates">
        <DatePicker picker={unit} format={format} value={start} onChange={setStart}
          aria-label="开始年月" placeholder={unit === "month" ? "开始月份" : "开始年份"} disabledDate={date => date.isAfter(dayjs(), unit)} />
        <DatePicker picker={unit} format={format} value={end} onChange={setEnd}
          aria-label="结束年月" placeholder={unit === "month" ? "结束月份" : "结束年份"}
          disabledDate={date => date.isAfter(dayjs(), unit) || Boolean(start && date.isBefore(start, unit))} />
      </div>
      {admin && <Select mode="multiple" allowClear maxTagCount="responsive" className="report-users"
        aria-label="筛选报表用户" placeholder="仅自己（可多选用户）" value={selected} onChange={setSelected}
        options={users.map(account => ({ value: account.id, label: account.username }))} />}
    </div>
    {usersError && <Alert type="warning" message={usersError} />}
    {error ? <Alert type="error" message={error} /> : loading ? <Skeleton active /> : <>
      {kind === "assets" ? <>
        <Space wrap size="large">
          <Statistic title={last ? `资产结余 · ${last.asOf}` : "期末资产结余"} value={last ? yuan(last.balance) : "—"} />
          <Statistic title="本金增长率" value={percent(last?.principalGrowth ?? null)} />
          <Statistic title="利息增长率" value={percent(last?.interestGrowth ?? null)} />
        </Space>
        <Typography.Paragraph type="secondary" className="report-scope">
          结余为在存本金加持仓市值。本金增长率按期末在存本金与持仓成本计算，利息增长率按各期实收存款利息计算。持仓采用期末前最近一次已记录的估值。
        </Typography.Paragraph>
        <Select aria-label="图表指标" value={metric} onChange={setMetric}
          options={Object.entries(metrics).map(([value, label]) => ({ value, label }))} />
      </> : <Statistic title={amountLabel} value={yuan(cashRows.reduce((sum, row) => sum + row.amount, 0))} />}
      <Trend points={chartPoints} label={chartLabel} format={kind === "assets" && metric !== "balance" ? percent : yuan}
        onSelect={period => openBreakdown(period, chartMetric)} />
      {kind === "assets" ? <Table<AssetPoint> rowKey="period" dataSource={assetRows} scroll={{ x: 760 }} columns={[
        { title: "期间", dataIndex: "period" },
        { title: "期末结余", dataIndex: "balance", align: "right", render: (value, row) => amountLink(value, row.period) },
        { title: "期末本金", dataIndex: "principal", align: "right", render: (value, row) => amountLink(value, row.period, "principal") },
        { title: "本期实收利息", dataIndex: "interest", align: "right", render: (value, row) => amountLink(value, row.period, "interest") },
        { title: "本金增长率", dataIndex: "principalGrowth", align: "right", render: percent },
        { title: "利息增长率", dataIndex: "interestGrowth", align: "right", render: percent }
      ]} /> : <Table<CashPoint> rowKey="period" dataSource={cashRows} columns={[
        { title: "期间", dataIndex: "period" },
        { title: amountLabel, dataIndex: "amount", align: "right", render: (value, row) => amountLink(value, row.period) }
      ]} />}
    </>}
    <Modal title={`${selection?.period ?? ""} · ${breakdownLabel}${person ? ` · ${person.name}` : ""}`}
      open={Boolean(selection)} onCancel={() => setSelection(undefined)}
      footer={person ? <Button onClick={() => setPerson(undefined)}>返回人员汇总</Button> : null}>
      {breakdownError ? <Alert type="error" message={breakdownError} /> : !breakdown ? <Skeleton active /> : <>
        <Statistic title={person ? "个人合计" : "所选用户合计"} value={yuan(person?.amount ?? breakdown.total)} />
        {person ? <Table<BreakdownRow> rowKey="name" size="small" pagination={false} dataSource={person.categories}
          columns={[
            { title: "类型", dataIndex: "name" },
            { title: "金额", dataIndex: "amount", align: "right", render: yuan },
            { title: "占个人合计", dataIndex: "share", align: "right", render: percent }
          ]} /> : <Table<Person> rowKey="id" size="small" pagination={false} dataSource={breakdown.users}
          columns={[
            { title: "用户", dataIndex: "name" },
            { title: "金额", dataIndex: "amount", align: "right", render: (value, row) =>
              <Button type="link" className="report-amount" onClick={() => setPerson(row)}>{yuan(value)}</Button> },
            { title: "占所选用户合计", dataIndex: "share", align: "right", render: percent }
          ]} />}
      </>}
    </Modal>
  </Card>;
}
