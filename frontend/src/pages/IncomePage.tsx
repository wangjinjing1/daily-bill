import { DownloadOutlined, PlusOutlined, SwapOutlined } from "@ant-design/icons";
import { Button, Card, DatePicker, Form, Input, InputNumber, Modal, Select, Space, Statistic, Table, Typography, message } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { FinanceDates } from "../components/FinanceDates";
import { dateParams, exportFinance, financeError, formatDay, yuan, type DateRange, type DirectoryItem } from "../finance";

type Entry = { key: string; date: string; label: string; note: string; amount: string; balance: string };
type Statement = { items: Entry[]; balance: string; hasOpening: boolean; firstDate?: string };
type Filters = { scope?: string; min?: number; max?: number; start?: string; end?: string };
type Editor = { occurredOn: Dayjs; amount: number; typeId?: number; note?: string };

export function IncomePage() {
  const [form] = Form.useForm<Editor>();
  const [filtersForm] = Form.useForm<Filters>();
  const [range, setRange] = useState<DateRange>(null);
  const [filters, setFilters] = useState<Filters>({});
  const [statement, setStatement] = useState<Statement>();
  const [types, setTypes] = useState<DirectoryItem[]>([]);
  const [editor, setEditor] = useState<"income" | "opening">();
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);

  async function load(params: Filters, signal?: AbortSignal) {
    setLoading(true);
    try {
      const { data } = await api.get<Statement>("/finance/cash", { params, signal });
      if (!signal?.aborted) setStatement(data);
    } catch (error) {
      if (!signal?.aborted) message.error(financeError(error));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void load(filters, controller.signal);
    return () => controller.abort();
  }, [filters]);

  useEffect(() => {
    const controller = new AbortController();
    void api.get<DirectoryItem[]>("/finance/directory/income-type", { signal: controller.signal })
      .then(({ data }) => setTypes(data))
      .catch(error => { if (!controller.signal.aborted) message.error(financeError(error)); });
    return () => controller.abort();
  }, []);

  function open(mode: "income" | "opening") {
    const first = statement?.firstDate;
    form.resetFields();
    form.setFieldsValue({
      occurredOn: mode === "opening" && first ? dayjs(first) : dayjs(),
      typeId: types.find(type => type.enabled && type.isDefault)?.id
    });
    setEditor(mode);
  }

  function readFilters() {
    const params = { ...filtersForm.getFieldsValue(), ...dateParams(range) };
    if (params.start && params.end && params.start > params.end) throw new Error("结束日期不能早于开始日期");
    if (params.min != null && params.max != null && params.min > params.max) throw new Error("最大金额不能小于最小金额");
    return params;
  }

  return <Space direction="vertical" size={16} className="finance-page">
    <Card className="page-card">
      <div className="page-head">
        <Statistic title="活期余额" value={statement ? yuan(statement.balance) : "—"} />
        <Space wrap>
          {statement && !statement.hasOpening && <Button onClick={() => open("opening")}>设置期初余额</Button>}
          <Link to="/assets?transfer=1" className="ant-btn ant-btn-default"><SwapOutlined /> 转入储蓄</Link>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => open("income")}>新增收入</Button>
        </Space>
      </div>
    </Card>
    <Card className="page-card">
      <Typography.Title level={4}>活期流水</Typography.Title>
      <Form form={filtersForm} layout="inline" className="finance-filters" onFinish={() => {
        try { setFilters(readFilters()); } catch (error) { message.error(financeError(error)); }
      }}>
        <FinanceDates value={range} onChange={setRange} />
        <Form.Item name="scope">
          <Select allowClear placeholder="全部流水" aria-label="流水范围" options={[
            { label: "全部收入", value: "income" }, ...types.map(type => ({ label: type.name, value: String(type.id) }))
          ]} />
        </Form.Item>
        <Form.Item name="min"><InputNumber min={0} precision={2} placeholder="最小金额" aria-label="最小金额" /></Form.Item>
        <Form.Item name="max"><InputNumber min={0} precision={2} placeholder="最大金额" aria-label="最大金额" /></Form.Item>
        <Space wrap>
          <Button type="primary" htmlType="submit">查询</Button>
          <Button onClick={() => { filtersForm.resetFields(); setRange(null); setFilters({}); }}>重置</Button>
          <Button icon={<DownloadOutlined />} onClick={async () => {
            try {
              const params = readFilters();
              setFilters(params);
              await exportFinance("cash", params.scope ? "收入流水" : "活期流水", params);
            } catch (error) { message.error(financeError(error)); }
          }}>导出流水</Button>
        </Space>
      </Form>
      <Table<Entry> rowKey="key" dataSource={statement?.items} loading={loading} scroll={{ x: 700 }}
        columns={[
          { title: "日期", dataIndex: "date", width: 110 },
          { title: "类别", dataIndex: "label", width: 135 },
          { title: "备注", dataIndex: "note" },
          { title: "变动金额", dataIndex: "amount", align: "right", width: 125, render: value => yuan(value) },
          { title: "变动后余额", dataIndex: "balance", align: "right", width: 135, render: value => yuan(value) }
        ]} />
    </Card>
    <Modal title={editor === "opening" ? "设置期初余额" : "新增收入"} open={Boolean(editor)} confirmLoading={saving}
      onCancel={() => { if (!saving) setEditor(undefined); }} onOk={form.submit}>
      <Form form={form} layout="vertical" onFinish={async values => {
        if (saving) return;
        setSaving(true);
        try {
          await api.post(editor === "opening" ? "/finance/cash/opening" : "/finance/income", {
            ...values, occurredOn: formatDay(values.occurredOn)
          });
          setEditor(undefined);
          setFilters({ ...filters });
          message.success("已保存");
        } catch (error) { message.error(financeError(error)); }
        finally { setSaving(false); }
      }}>
        <Form.Item label="日期" name="occurredOn" rules={[{ required: true }]}><DatePicker placeholder="请选择日期" /></Form.Item>
        {editor === "income" && <Form.Item label="收入类型" name="typeId" rules={[{ required: true }]}>
          <Select placeholder="请选择收入类型" options={types.filter(type => type.enabled).map(type => ({ value: type.id, label: type.name }))} />
        </Form.Item>}
        <Form.Item label="金额（元）" name="amount" rules={[{ required: true }]}>
          <InputNumber min={editor === "opening" ? 0 : 0.01} precision={2} />
        </Form.Item>
        {editor === "income" && <Form.Item label="备注" name="note"><Input.TextArea maxLength={255} /></Form.Item>}
      </Form>
    </Modal>
  </Space>;
}
