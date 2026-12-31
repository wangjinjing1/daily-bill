import { DownloadOutlined, EditOutlined, PlusOutlined } from "@ant-design/icons";
import { Button, Card, DatePicker, Form, Input, InputNumber, Modal, Select, Space, Statistic, Table, Tabs, Tag, Typography, message } from "antd";
import type { Key } from "react";
import dayjs, { type Dayjs } from "dayjs";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { FinanceDates } from "../components/FinanceDates";
import { dateParams, exportFinance, financeError, formatDay, todayRange, yuan, type DateRange, type DirectoryItem } from "../finance";

type Kind = "deposit" | "fund" | "stock";
type Deposit = {
  id: number; bankId: number; bank?: string; name: string; principal: string; start: string; end: string; rate: string;
  previousId: number | null; hasWithdrawalHistory: boolean;
  estimatedInterest: string; closedOn?: string; actual?: string; due: boolean; status: keyof typeof statuses;
};
type Holding = { id: number; name: string; code: string; quantity: string; cost: string; price: string; pricedOn: string; value: string; profit: string };
type Mode = "new" | "existing" | "editDeposit" | "withdraw" | "settle" | "renew" | "holding";
type Fields = {
  name?: string; bankId?: number; principal?: number; start?: Dayjs; end?: Dayjs; rate?: number; actual?: number;
  withdrawalPrincipal?: number;
  includeInterest?: "all" | "principal"; closedOn?: Dayjs; code?: string; quantity?: number; cost?: number; price?: number; pricedOn?: Dayjs;
};
const kinds = { deposit: "定期存款", fund: "基金", stock: "股票" };
const totalLabels = { deposit: "未结清存款本金总额", fund: "基金持仓总市值", stock: "股票持仓总市值" };
const statuses = { ACTIVE: "在存", WITHDRAWN: "提前支取", SETTLED: "已结清", RENEWED: "已转存" };
const termPresets = [
  { label: "一个月", months: 1 },
  { label: "三个月", months: 3 },
  { label: "一年", months: 12 },
  { label: "两年", months: 24 },
  { label: "三年", months: 36 },
  { label: "五年", months: 60 }
];

export function AssetsPage() {
  const [params, setParams] = useSearchParams();
  const [form] = Form.useForm<Fields>();
  const [kind, setKind] = useState<Kind>("deposit");
  const [assetSorts, setAssetSorts] = useState<Partial<Record<Kind, { key: string; order: "ascend" | "descend" }>>>({});
  const sort = assetSorts[kind];
  const sortDirection = sort ? (sort.order === "ascend" ? "asc" : "desc") : undefined;
  const sortProps = (key: string) => ({ sorter: true as const, sortOrder: sort?.key === key ? sort.order : null });
  type ColumnSort = { columnKey?: Key; order?: "ascend" | "descend" | null };
  const changeSort = (_: unknown, __: unknown, sorter: ColumnSort | ColumnSort[], extra: { action: string }) => {
    if (extra.action !== "sort" || Array.isArray(sorter)) return;
    const { columnKey, order } = sorter;
    setAssetSorts(previous => ({ ...previous, [kind]: typeof columnKey === "string" && order ? { key: columnKey, order } : undefined }));
  };
  const [range, setRange] = useState<DateRange>(todayRange);
  const [bankId, setBankId] = useState<number>();
  const [query, setQuery] = useState(() => ({ ...dateParams(todayRange()), bankId: undefined as number | undefined }));
  const [banks, setBanks] = useState<DirectoryItem[]>([]);
  const [deposits, setDeposits] = useState<Deposit[]>([]);
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [assetTotal, setAssetTotal] = useState<string>();
  const [assetRevision, setAssetRevision] = useState(0);
  const [balance, setBalance] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<Mode>();
  const [deposit, setDeposit] = useState<Deposit>();
  const [holding, setHolding] = useState<Holding>();
  const [saving, setSaving] = useState(false);
  const actual = Form.useWatch("actual", form);
  const withdrawalPrincipal = Form.useWatch("withdrawalPrincipal", form);
  const includeInterest = Form.useWatch("includeInterest", form);
  const start = Form.useWatch("start", form);
  const end = Form.useWatch("end", form);
  const rate = Form.useWatch("rate", form);
  const inputPrincipal = Form.useWatch("principal", form);
  const principal = mode === "renew" && deposit
    ? Number(deposit.principal) + (includeInterest === "all" ? Number(actual ?? 0) : 0) : inputPrincipal;
  const term = start && end ? end.startOf("day").diff(start.startOf("day"), "day") : 0;
  const estimated = principal && rate != null && term > 0 ? Math.round(principal * rate * term / 365) / 100 : undefined;

  useEffect(() => {
    const controller = new AbortController();
    const config = { params: { ...query, sortBy: sort?.key, sortDirection }, signal: controller.signal };
    setLoading(true);
    const request = kind === "deposit"
      ? api.get<Deposit[]>("/finance/deposits", config).then(({ data }) => { if (!controller.signal.aborted) setDeposits(data); })
      : api.get<Holding[]>(`/finance/holdings/${kind}`, config).then(({ data }) => { if (!controller.signal.aborted) setHoldings(data); });
    void request.catch(error => { if (!controller.signal.aborted) message.error(financeError(error)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [kind, query, sort?.key, sortDirection]);

  useEffect(() => {
    const controller = new AbortController();
    void api.get<{ total: string }>(`/finance/asset-total/${kind}`, { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setAssetTotal(data.total); })
      .catch(error => {
        if (!controller.signal.aborted) {
          setAssetTotal(undefined);
          message.error(financeError(error));
        }
      });
    return () => controller.abort();
  }, [kind, assetRevision]);

  useEffect(() => {
    const controller = new AbortController();
    void api.get<DirectoryItem[]>("/finance/directory/bank", { signal: controller.signal })
      .then(({ data }) => setBanks(data))
      .catch(error => { if (!controller.signal.aborted) message.error(financeError(error)); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (params.get("transfer") !== "1") return;
    form.resetFields();
    form.setFieldsValue({ start: dayjs() });
    setMode("new");
    setParams({}, { replace: true });
  }, [params, form, setParams]);

  useEffect(() => {
    if (mode !== "new") return;
    const controller = new AbortController();
    setBalance(undefined);
    void api.get<{ balance: string }>("/finance/cash", { signal: controller.signal })
      .then(({ data }) => setBalance(data.balance))
      .catch(error => { if (!controller.signal.aborted) message.error(financeError(error)); });
    return () => controller.abort();
  }, [mode]);

  function open(next: Mode, row?: Deposit, position?: Holding) {
    setDeposit(row);
    setHolding(position);
    form.resetFields();
    if (next === "holding") {
      form.setFieldsValue(position ? { ...position, quantity: Number(position.quantity), cost: Number(position.cost),
        price: Number(position.price), pricedOn: dayjs(position.pricedOn) } : { pricedOn: dayjs() });
    } else if (next === "editDeposit" && row) {
      form.setFieldsValue({ name: row.name, bankId: row.bankId, principal: Number(row.principal),
        start: dayjs(row.start), end: dayjs(row.end), rate: Number(row.rate) });
    } else if (next === "new") form.setFieldsValue({ start: dayjs() });
    else if (next === "renew") form.setFieldsValue({ start: dayjs(), includeInterest: "all" });
    else form.setFieldsValue({
      closedOn: row?.due && next === "withdraw" ? dayjs(row.end).subtract(1, "day") : dayjs(),
      withdrawalPrincipal: next === "withdraw" && row ? Number(row.principal) : undefined
    });
    setMode(next);
  }

  function selectedFilters() {
    const dates = dateParams(range);
    if (dates.start && dates.end && dates.start > dates.end) throw new Error("结束日期不能早于开始日期");
    return { ...dates, bankId: kind === "deposit" ? bankId : undefined };
  }

  async function save(values: Fields) {
    if (saving) return;
    setSaving(true);
    try {
      const body = { ...values, includeInterest: values.includeInterest === "all", start: formatDay(values.start), end: formatDay(values.end),
        closedOn: formatDay(values.closedOn), pricedOn: formatDay(values.pricedOn) };
      if (mode === "new") await api.post("/finance/deposits", body);
      else if (mode === "existing") await api.post("/finance/deposits/existing", body);
      else if (mode === "editDeposit" && deposit) await api.put(`/finance/deposits/${deposit.id}`, body);
      else if (mode === "holding") {
        const url = `/finance/holdings/${kind}`;
        if (holding) await api.put(`${url}/${holding.id}`, body);
        else await api.post(url, body);
      } else if (deposit) {
        await api.post(`/finance/deposits/${deposit.id}/${mode}`, {
          ...body, expectedPrincipal: mode === "withdraw" ? deposit.principal : undefined
        });
      }
      setMode(undefined);
      setQuery({ ...query });
      setAssetRevision(revision => revision + 1);
      message.success("已保存");
    } catch (error) { message.error(financeError(error)); }
    finally { setSaving(false); }
  }

  const required = [{ required: true }];
  const title = mode === "editDeposit" ? "编辑定期存款" : mode === "existing" ? "补录已有存款" : mode === "new" ? "从活期转入储蓄" : mode === "renew" ? "到期转存" :
    mode === "withdraw" ? "提前支取" : mode === "settle" ? "到期结清" : holding ? "编辑持仓" : "新增持仓";
  const enteringDeposit = mode === "new" || mode === "existing" || mode === "editDeposit";
  const showTerm = enteringDeposit || mode === "renew";
  const termsLocked = mode === "editDeposit" && Boolean(deposit?.hasWithdrawalHistory);
  const principalLocked = termsLocked || (mode === "editDeposit" && deposit?.previousId != null);

  return <Card className="page-card finance-page">
    <div className="page-head">
      <Typography.Title level={3}>储蓄与理财</Typography.Title>
      <Space wrap>
        {kind === "deposit" && <Link to="/settings?tab=banks">银行管理</Link>}
        {kind === "deposit" && <Button onClick={() => open("existing")}>补录已有存款</Button>}
        <Button type="primary" icon={<PlusOutlined />} onClick={() => open(kind === "deposit" ? "new" : "holding")}>
          {kind === "deposit" ? "转入储蓄" : "新增持仓"}
        </Button>
      </Space>
    </div>
    <Tabs activeKey={kind} items={Object.entries(kinds).map(([key, label]) => ({ key, label }))}
      onChange={key => {
        setKind(key as Kind);
        setAssetTotal(undefined);
        setDeposits([]);
        setHoldings([]);
        setQuery({ ...dateParams(range), bankId: key === "deposit" ? bankId : undefined });
      }} />
    <Statistic className="finance-asset-total" title={totalLabels[kind]}
      value={assetTotal === undefined ? "—" : yuan(assetTotal)} />
    <div className="finance-filters">
      <FinanceDates value={range} onChange={setRange} />
      {kind === "deposit" && <Select aria-label="银行" placeholder="全部银行" allowClear value={bankId} onChange={setBankId}
        options={banks.map(bank => ({ value: bank.id, label: bank.name }))} />}
      <Space wrap>
        <Button type="primary" onClick={() => {
          try { setQuery(selectedFilters()); } catch (error) { message.error(financeError(error)); }
        }}>查询</Button>
        <Button icon={<DownloadOutlined />} onClick={async () => {
          try {
            const filters = selectedFilters();
            setQuery(filters);
            const result = await exportFinance(kind, kinds[kind], { ...filters, sortBy: sort?.key, sortDirection });
            if (result.nativeSaved) {
              message.success(`已保存到系统下载文件夹：${result.filename}`);
            }
          } catch (error) { message.error(financeError(error)); }
        }}>导出{kinds[kind]}</Button>
      </Space>
    </div>
    <Typography.Paragraph type="secondary">{kind === "deposit" ? "按在存期间查询，包含历史存款" : "按最新估值日期查询"}</Typography.Paragraph>
    {kind === "deposit" ? <Table<Deposit> key={kind} rowKey="id" loading={loading} dataSource={deposits} scroll={{ x: 950 }} onChange={changeSort}
      columns={[
        { title: "银行 / 存款", render: (_, row) => <>{row.bank}<br />{row.name}</> },
        { title: "本金", key: "principal", dataIndex: "principal", ...sortProps("principal"), render: yuan },
        { title: "存款期限", key: "term", ...sortProps("term"), render: (_, row) => <>{row.start}<br />{row.end}</> },
        { title: "年利率", key: "rate", dataIndex: "rate", ...sortProps("rate"), render: value => `${Number(value)}%` },
        { title: "预计 / 实收利息", key: "interest",
          ...sortProps("interest"),
          render: (_, row) => <>{yuan(row.estimatedInterest)}<br />{row.actual == null ? "—" : yuan(row.actual)}</> },
        { title: "状态", render: (_, row) => <Tag color={row.due ? "gold" : undefined}>{row.due ? "到期待处理" : statuses[row.status]}</Tag> },
        { title: "操作", render: (_, row) => row.status === "ACTIVE" && <Space wrap>
          <Button size="small" icon={<EditOutlined />} onClick={() => open("editDeposit", row)}>编辑</Button>
          {row.due && <><Button size="small" onClick={() => open("settle", row)}>结清</Button><Button size="small" onClick={() => open("renew", row)}>转存</Button></>}
          <Button size="small" onClick={() => open("withdraw", row)}>提前支取</Button>
        </Space> }
      ]} /> : <Table<Holding> key={kind} rowKey="id" loading={loading} dataSource={holdings} scroll={{ x: 760 }} onChange={changeSort}
      columns={[
        { title: "名称 / 代码", render: (_, row) => <>{row.name}<br />{row.code}</> },
        { title: kind === "fund" ? "份额" : "股数", dataIndex: "quantity", render: Number },
        { title: "成本", key: "cost", dataIndex: "cost", ...sortProps("cost"), render: yuan },
        { title: "市值", key: "value", dataIndex: "value", ...sortProps("value"), render: yuan },
        { title: "浮动盈亏", key: "profit", dataIndex: "profit", ...sortProps("profit"), render: yuan },
        { title: "估值日期", dataIndex: "pricedOn" },
        { title: "操作", render: (_, row) => <Button size="small" icon={<EditOutlined />} onClick={() => open("holding", undefined, row)}>编辑</Button> }
      ]} />}
    <Modal title={title} open={Boolean(mode)} onOk={form.submit} confirmLoading={saving}
      onCancel={() => { if (!saving) setMode(undefined); }}>
      <Form form={form} layout="vertical" onFinish={save}>
        {enteringDeposit && <>
          {mode === "new" && <Typography.Paragraph>可用活期余额 {balance === undefined ? "—" : yuan(balance)}</Typography.Paragraph>}
          {mode === "existing" && <Typography.Paragraph type="secondary">登记已存入银行的定期存款，本次补录不扣减活期余额。</Typography.Paragraph>}
          {principalLocked && <Typography.Paragraph type="secondary">{termsLocked
            ? "已有部分支取记录，可修改银行和名称。"
            : "本金和起息日沿用转存记录。"}</Typography.Paragraph>}
          <Form.Item label={mode === "new" ? "转入金额（元）" : "本金（元）"} name="principal" rules={required}>
            <InputNumber min={0.01} precision={2} disabled={principalLocked} />
          </Form.Item>
          <Form.Item label="银行" name="bankId" rules={required}><Select placeholder="请选择银行"
            options={banks.filter(bank => bank.enabled || (mode === "editDeposit" && bank.id === deposit?.bankId))
              .map(bank => ({ label: bank.name, value: bank.id }))} /></Form.Item>
          {!banks.some(bank => bank.enabled) && <Typography.Paragraph><Link to="/settings?tab=banks">添加银行</Link></Typography.Paragraph>}
          <Form.Item label="存款名称" name="name" rules={required}><Input maxLength={100} /></Form.Item>
          {mode === "new" && balance !== undefined && principal != null && <Typography.Paragraph>
            {principal > Number(balance) ? <Typography.Text type="danger">活期余额不足</Typography.Text> :
              <>转入后余额 {yuan(Number(balance) - principal)}</>}
          </Typography.Paragraph>}
        </>}
        {deposit && !enteringDeposit && mode !== "holding" &&
          <Typography.Paragraph>{deposit.bank} · {deposit.name} · 剩余本金 {yuan(deposit.principal)}</Typography.Paragraph>}
        {mode === "withdraw" && deposit &&
          <Form.Item label="支取本金（元）" name="withdrawalPrincipal" rules={[
            { required: true, type: "number", min: 0.01, max: Number(deposit.principal),
              message: "支取本金须大于零且不能超过剩余本金" }
          ]}>
            <InputNumber min={0.01} precision={2} style={{ width: "100%" }} />
          </Form.Item>}
        {(mode === "renew" || mode === "withdraw" || mode === "settle") &&
          <Form.Item label={mode === "withdraw" ? "本次支取实收利息（元）" : "实收利息（元）"} name="actual" rules={required}>
            <InputNumber min={0} precision={2} />
          </Form.Item>}
        {mode === "withdraw" && deposit && withdrawalPrincipal != null &&
          withdrawalPrincipal > 0 && withdrawalPrincipal <= Number(deposit.principal) && <>
            {actual != null && <Typography.Paragraph>本次到账本息 {yuan(withdrawalPrincipal + actual)}</Typography.Paragraph>}
            <Typography.Paragraph>支取后剩余本金 {yuan(Number(deposit.principal) - withdrawalPrincipal)}</Typography.Paragraph>
          </>}
        {mode === "renew" && <>
          <Form.Item label="转存方式" name="includeInterest"><Select options={[
            { value: "all", label: "本金＋利息" }, { value: "principal", label: "仅本金" }
          ]} /></Form.Item>
          <Typography.Paragraph>新本金 {yuan(principal ?? 0)}</Typography.Paragraph>
        </>}
        {(mode === "withdraw" || mode === "settle") &&
          <Form.Item label="到账日期" name="closedOn" rules={required}><DatePicker placeholder="请选择日期" /></Form.Item>}
        {showTerm && <>
          <Form.Item label="起息日" name="start" rules={required}><DatePicker placeholder="请选择起息日" disabled={principalLocked} /></Form.Item>
          {!termsLocked && <Form.Item label="快捷期限">
            <Space wrap>
              {termPresets.map(({ label, months }) => (
                <Button key={months} disabled={!start?.isValid()} onClick={() => {
                  const startDate = form.getFieldValue("start");
                  if (startDate?.isValid()) form.setFieldValue("end", startDate.add(months, "month"));
                }}>{label}</Button>
              ))}
            </Space>
          </Form.Item>}
          <Form.Item label="到期日" name="end" dependencies={["start"]} rules={[
            ...required,
            ({ getFieldValue }) => ({
              validator(_, value: Dayjs | null) {
                const startDate = getFieldValue("start") as Dayjs | null;
                return value && startDate && !value.isAfter(startDate, "day")
                  ? Promise.reject(new Error("到期日须晚于起息日")) : Promise.resolve();
              }
            })
          ]}><DatePicker placeholder="请选择到期日" disabled={termsLocked} /></Form.Item>
          <Form.Item label="年利率（%）" name="rate" rules={required}><InputNumber min={0} max={100} precision={4} disabled={termsLocked} /></Form.Item>
          <Typography.Paragraph>预计到期利息 {estimated === undefined ? "待试算" : yuan(estimated)}</Typography.Paragraph>
          {estimated !== undefined && <Typography.Paragraph>预计本息 {yuan(Number(principal) + estimated)}</Typography.Paragraph>}
        </>}
        {mode === "holding" && <>
          <Form.Item label="名称" name="name" rules={required}><Input maxLength={100} /></Form.Item>
          <Form.Item label="代码" name="code" rules={required}><Input maxLength={50} /></Form.Item>
          <Form.Item label={kind === "fund" ? "份额" : "股数"} name="quantity" rules={required}>
            <InputNumber min={kind === "fund" ? 0.0001 : 1} precision={kind === "fund" ? 4 : 0} />
          </Form.Item>
          <Form.Item label="成本（元）" name="cost" rules={required}><InputNumber min={0} precision={2} /></Form.Item>
          <Form.Item label={kind === "fund" ? "单位净值" : "股价"} name="price" rules={required}><InputNumber min={0} precision={4} /></Form.Item>
          <Form.Item label="估值日期" name="pricedOn" rules={required}><DatePicker placeholder="请选择估值日期" /></Form.Item>
        </>}
      </Form>
    </Modal>
  </Card>;
}
