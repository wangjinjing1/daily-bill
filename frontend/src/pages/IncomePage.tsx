import { DownloadOutlined, EditOutlined, PlusOutlined, SwapOutlined } from "@ant-design/icons";
import { Button, Card, DatePicker, Form, Grid, Input, InputNumber, Modal, Select, Space, Statistic, Table, Typography, message } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { FinanceDates } from "../components/FinanceDates";
import { dateParams, exportFinance, financeError, formatDay, yuan, type DateRange, type DirectoryItem } from "../finance";

type Entry = { key: string; date: string; label: string; note: string; amount: string; balance: string; incomeId?: number; typeId?: number };
type Statement = { items: Entry[]; balance: string; hasOpening: boolean; firstDate?: string };
type Filters = { scope?: string; min?: number; max?: number; start?: string; end?: string };
type Editor = { occurredOn: Dayjs; amount: number; typeId?: number; recipientId?: number; note?: string };
type EditorMode = "income" | "opening" | "transfer";
type Recipient = { id: number; username: string };

export function IncomePage() {
  const isMobile = !Grid.useBreakpoint().md;
  const [form] = Form.useForm<Editor>();
  const [filtersForm] = Form.useForm<Filters>();
  const [range, setRange] = useState<DateRange>(null);
  const [filters, setFilters] = useState<Filters>({});
  const [statement, setStatement] = useState<Statement>();
  const [types, setTypes] = useState<DirectoryItem[]>([]);
  const [editor, setEditor] = useState<EditorMode>();
  const [editingIncome, setEditingIncome] = useState<Entry>();
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [loadingRecipients, setLoadingRecipients] = useState(false);
  const transferRequestId = useRef("");
  const submitting = useRef(false);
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

  useEffect(() => {
    if (editor !== "transfer") return;
    const controller = new AbortController();
    setRecipients([]);
    setLoadingRecipients(true);
    void api.get<Recipient[]>("/finance/cash/recipients", { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setRecipients(data); })
      .catch(error => { if (!controller.signal.aborted) message.error(financeError(error)); })
      .finally(() => { if (!controller.signal.aborted) setLoadingRecipients(false); });
    return () => controller.abort();
  }, [editor]);

  function open(mode: EditorMode, entry?: Entry) {
    const first = statement?.firstDate;
    setEditingIncome(entry);
    form.resetFields();
    form.setFieldsValue(entry ? {
      occurredOn: dayjs(entry.date), typeId: entry.typeId, amount: Number(entry.amount), note: entry.note
    } : {
      occurredOn: mode === "opening" && first ? dayjs(first) : dayjs(),
      typeId: types.find(type => type.enabled && type.isDefault)?.id
    });
    if (mode === "transfer") {
      transferRequestId.current = Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte => byte.toString(16).padStart(2, "0")).join("");
    }
    setEditor(mode);
  }

  function readFilters() {
    const params = { ...filtersForm.getFieldsValue(), ...dateParams(range) };
    if (params.start && params.end && params.start > params.end) throw new Error("结束日期不能早于开始日期");
    if (params.min != null && params.max != null && params.min > params.max) throw new Error("最大金额不能小于最小金额");
    return params;
  }

  return <Space direction="vertical" size={16} className="finance-page">
    <Card className="page-card cash-balance-card">
      <div className="page-head">
        <Statistic title="活期余额" value={statement ? yuan(statement.balance) : "—"} />
        <Space wrap>
          {statement && !statement.hasOpening && <Button onClick={() => open("opening")}>设置期初余额</Button>}
          <Link to="/assets?transfer=1" className="ant-btn ant-btn-default"><SwapOutlined /> 转入储蓄</Link>
          <Button icon={<SwapOutlined />} onClick={() => open("transfer")}>转给其他用户</Button>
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
            { label: "全部收入", value: "income" }, { label: "内部划转", value: "transfer" },
            ...types.map(type => ({ label: type.name, value: String(type.id) }))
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
              const result = await exportFinance("cash", params.scope === "transfer" ? "内部划转流水" : params.scope ? "收入流水" : "活期流水", params);
              if (result.nativeSaved) {
                message.success(`已保存到系统下载文件夹：${result.filename}`);
              }
            } catch (error) { message.error(financeError(error)); }
          }}>导出流水</Button>
        </Space>
      </Form>
      <Table<Entry> rowKey="key" dataSource={statement?.items} loading={loading} scroll={{ x: 700 }}
        columns={[
          { title: "日期", dataIndex: "date", width: 110 },
          { title: "类别", dataIndex: "label", width: 165, render: (label, entry) => (
            <Space direction={isMobile ? "vertical" : "horizontal"} wrap size={4}>
              <span>{label}</span>
              {entry.incomeId != null && <Button type="link" icon={<EditOutlined />} style={{ paddingInline: 0 }}
                aria-label={`编辑收入：${entry.date} ${label}`} onClick={() => open("income", entry)}>编辑</Button>}
            </Space>
          ) },
          { title: "备注", dataIndex: "note" },
          { title: "变动金额", dataIndex: "amount", align: "right", width: 125, render: value => yuan(value) },
          { title: "变动后余额", dataIndex: "balance", align: "right", width: 135, render: value => yuan(value) }
        ]} />
    </Card>
    <Modal title={editor === "transfer" ? "转给其他用户" : editor === "opening" ? "设置期初余额" : editingIncome ? "编辑收入" : "新增收入"}
      open={Boolean(editor)} confirmLoading={saving} okText={editor === "transfer" ? "确认转账" : undefined}
      onCancel={() => { if (!saving) setEditor(undefined); }} onOk={form.submit}>
      <Form form={form} layout="vertical" onFinish={async values => {
        if (submitting.current) return;
        submitting.current = true;
        setSaving(true);
        try {
          if (editor === "transfer") {
            const { recipientId, amount, note } = values;
            await api.post("/finance/cash/transfers", { recipientId, amount, note, requestId: transferRequestId.current });
          } else {
            const payload = { ...values, occurredOn: formatDay(values.occurredOn) };
            if (editor === "income" && editingIncome?.incomeId != null) {
              await api.put(`/finance/income/${editingIncome.incomeId}`, payload);
            } else {
              await api.post(editor === "opening" ? "/finance/cash/opening" : "/finance/income", payload);
            }
          }
          setEditor(undefined);
          setFilters({ ...filters });
          message.success(editor === "transfer" ? "划转成功" : "已保存");
        } catch (error) { message.error(financeError(error)); }
        finally { submitting.current = false; setSaving(false); }
      }}>
        {editor === "transfer" ? <>
          <Typography.Paragraph>可用活期余额 {statement ? yuan(statement.balance) : "—"}</Typography.Paragraph>
          <Form.Item label="收款用户" name="recipientId" rules={[{ required: true, message: "请选择收款用户" }]}>
            <Select showSearch optionFilterProp="label" loading={loadingRecipients} placeholder="请选择收款用户"
              notFoundContent={loadingRecipients ? "加载中" : "没有可用的收款用户"}
              options={recipients.map(user => ({ value: user.id, label: user.username }))} />
          </Form.Item>
        </> : <Form.Item label="日期" name="occurredOn" rules={[{ required: true }]}><DatePicker placeholder="请选择日期" /></Form.Item>}
        {editor === "income" && <Form.Item label="收入类型" name="typeId" rules={[{ required: true }]}>
          <Select placeholder="请选择收入类型" options={types.filter(type => type.enabled || type.id === editingIncome?.typeId)
            .map(type => ({ value: type.id, label: type.enabled ? type.name : `${type.name}（已停用）` }))} />
        </Form.Item>}
        <Form.Item label="金额（元）" name="amount" rules={[{ required: true }]}>
          <InputNumber min={editor === "opening" ? 0 : 0.01} precision={2} />
        </Form.Item>
        {(editor === "income" || editor === "transfer") &&
          <Form.Item label="备注" name="note"><Input.TextArea maxLength={255} /></Form.Item>}
      </Form>
    </Modal>
  </Space>;
}
