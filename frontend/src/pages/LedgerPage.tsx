import { DeleteOutlined, EditOutlined, PlusOutlined, SearchOutlined, SettingOutlined } from "@ant-design/icons";
import {
  Button,
  Card,
  DatePicker,
  Form,
  Grid,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message
} from "antd";
import type { ColumnsType } from "antd/es/table";
import dayjs, { Dayjs } from "dayjs";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { useAuth } from "../auth";
import { extractBlobErrorMessage, saveExportedBlob } from "../download";
import { BillEntry, BillType, User } from "../types";

type LedgerResponse = {
  items: BillEntry[];
  total: number;
  page: number;
  pageSize: number;
  summaryAmount: string;
};

type ExportRangeForm = {
  exportCycleDay?: number;
};

type BillQueryFilters = {
  dates?: [Dayjs | null, Dayjs | null] | null;
  typeId?: number | null;
  minAmount?: number | null;
  maxAmount?: number | null;
};

function getErrorMessage(error: unknown) {
  if (
    typeof error === "object" &&
    error !== null &&
    "response" in error &&
    typeof (error as { response?: { data?: { message?: string } } }).response?.data?.message === "string"
  ) {
    return (error as { response?: { data?: { message?: string } } }).response!.data!.message!;
  }
  return "操作失败";
}

function getDefaultRange(): [Dayjs, Dayjs] {
  return [dayjs().subtract(1, "month").startOf("month"), dayjs().subtract(1, "month").endOf("month")];
}

function getExportRangeFromUser(user?: User | null): [Dayjs, Dayjs] | null {
  if (!user?.exportCycleDay) {
    return null;
  }

  const cycleDay = user.exportCycleDay;
  const today = dayjs();
  const currentMonthEnd = today.startOf("month").date(Math.min(cycleDay, today.daysInMonth()));
  const previousMonth = today.subtract(1, "month");
  const previousMonthEnd = previousMonth.startOf("month").date(Math.min(cycleDay, previousMonth.daysInMonth()));
  const end = today.isBefore(currentMonthEnd, "day") ? today : currentMonthEnd;
  const start = previousMonthEnd.add(1, "day");

  if (!start.isValid() || !end.isValid()) {
    return null;
  }

  return [start, end];
}

function getQueryRangeFromUser(user?: User | null): [Dayjs, Dayjs] | null {
  if (!user?.exportCycleDay) {
    return null;
  }

  const cycleDay = user.exportCycleDay;
  const today = dayjs();
  const currentCycleDay = today.startOf("month").date(Math.min(cycleDay, today.daysInMonth()));

  if (today.isSame(currentCycleDay, "day") || today.isBefore(currentCycleDay, "day")) {
    const previousMonth = today.subtract(1, "month");
    const previousCycleDay = previousMonth.startOf("month").date(Math.min(cycleDay, previousMonth.daysInMonth()));
    return [previousCycleDay.add(1, "day"), currentCycleDay];
  }

  const nextMonth = today.add(1, "month");
  const nextCycleDay = nextMonth.startOf("month").date(Math.min(cycleDay, nextMonth.daysInMonth()));
  return [currentCycleDay.add(1, "day"), nextCycleDay];
}

function MobileDateRange({
  value,
  onChange,
  placeholders
}: {
  value: [Dayjs | null, Dayjs | null] | null;
  onChange: (next: [Dayjs | null, Dayjs | null] | null) => void;
  placeholders: [string, string];
}) {
  const start = value?.[0] ?? null;
  const end = value?.[1] ?? null;

  return (
    <div className="mobile-date-range">
      <DatePicker value={start} placeholder={placeholders[0]} style={{ width: "100%" }} onChange={(next) => onChange([next, end])} />
      <DatePicker value={end} placeholder={placeholders[1]} style={{ width: "100%" }} onChange={(next) => onChange([start, next])} />
    </div>
  );
}

export function LedgerPage() {
  const [form] = Form.useForm();
  const [exportRangeForm] = Form.useForm<ExportRangeForm>();
  const { user, loading: authLoading, refreshUser } = useAuth();
  const screens = Grid.useBreakpoint();
  const isMobile = !screens.md;
  const [types, setTypes] = useState<BillType[]>([]);
  const [data, setData] = useState<LedgerResponse>({ items: [], total: 0, page: 1, pageSize: 10, summaryAmount: "0.00" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [sort, setSort] = useState<{ key: "occurredOn" | "amount"; order: "ascend" | "descend" }>({
    key: "occurredOn", order: "descend"
  });
  const direction = sort.order === "ascend" ? "asc" : "desc";
  const sortParams = sort.key === "amount" ? { amountOrder: direction } : { dateOrder: direction };
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [editingEntry, setEditingEntry] = useState<BillEntry | null>(null);
  const [range, setRange] = useState<[Dayjs, Dayjs]>(getDefaultRange());
  const [queryTypeId, setQueryTypeId] = useState<number | undefined>();
  const [queryDates, setQueryDates] = useState<[Dayjs | null, Dayjs | null] | null>(null);
  const [queryMinAmount, setQueryMinAmount] = useState<number | null>(null);
  const [queryMaxAmount, setQueryMaxAmount] = useState<number | null>(null);
  const [exportSettingsOpen, setExportSettingsOpen] = useState(false);
  const [savingExportSettings, setSavingExportSettings] = useState(false);
  const hasInitializedQueryRange = useRef(false);
  const hasSkippedInitialQueryRangeSync = useRef(false);
  const appliedFilters = useRef<BillQueryFilters>({});
  const latestRequest = useRef(0);

  const enabledTypes = useMemo(() => types.filter((item) => item.enabled), [types]);
  const preferredBillTypeId = useMemo(() => {
    const foodType = enabledTypes.find((item) => item.name === "饮食" || item.name === "餐饮");
    return foodType?.id;
  }, [enabledTypes]);

  const loadTypes = async () => {
    const response = await api.get<BillType[]>("/types");
    setTypes(response.data);
  };

  const loadBills = async (targetPage = page, targetPageSize = pageSize, filters?: BillQueryFilters) => {
    if (filters) appliedFilters.current = filters;
    const { dates, typeId, minAmount, maxAmount } = appliedFilters.current;
    const request = ++latestRequest.current;

    setLoading(true);
    try {
      const response = await api.get<LedgerResponse>("/bills", {
        params: {
          page: targetPage,
          pageSize: targetPageSize,
          ...sortParams,
          typeId: typeId ?? undefined,
          startDate: dates?.[0]?.format("YYYY-MM-DD"),
          endDate: dates?.[1]?.format("YYYY-MM-DD"),
          minAmount: minAmount ?? undefined,
          maxAmount: maxAmount ?? undefined
        }
      });
      if (request === latestRequest.current) setData(response.data);
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  };

  useEffect(() => {
    void loadTypes();
  }, []);

  useEffect(() => {
    if (authLoading) {
      return;
    }

    if (!hasInitializedQueryRange.current) {
      const nextQueryDates = getQueryRangeFromUser(user) ?? getDefaultRange();
      hasInitializedQueryRange.current = true;
      setQueryDates(nextQueryDates);
      appliedFilters.current = { dates: nextQueryDates };
    }
    void loadBills(page, pageSize).catch(error => message.error(getErrorMessage(error)));
  }, [authLoading, page, pageSize, sort]);

  useEffect(() => {
    const userRange = getExportRangeFromUser(user);
    setRange(userRange ?? getDefaultRange());
    if (!authLoading) {
      if (!hasSkippedInitialQueryRangeSync.current) {
        hasSkippedInitialQueryRangeSync.current = true;
        return;
      }

      const queryRange = getQueryRangeFromUser(user) ?? getDefaultRange();
      setQueryDates(queryRange);
      setPage(1);
      void loadBills(1, pageSize, { ...appliedFilters.current, dates: queryRange });
    }
  }, [user?.exportCycleDay]);

  const openCreateModal = () => {
    setEditingEntry(null);
    form.resetFields();
    form.setFieldsValue({
      occurredOn: dayjs(),
      billTypeId: preferredBillTypeId,
      amount: undefined,
      note: ""
    });
    setModalOpen(true);
  };

  const openEditModal = (entry: BillEntry) => {
    setEditingEntry(entry);
    form.setFieldsValue({
      occurredOn: dayjs(entry.occurredOn),
      billTypeId: entry.billTypeId,
      amount: Number(entry.amount),
      note: entry.note ?? ""
    });
    setModalOpen(true);
  };

  const openExportSettings = () => {
    exportRangeForm.setFieldsValue({
      exportCycleDay: user?.exportCycleDay ?? undefined
    });
    setExportSettingsOpen(true);
  };

  const columns: ColumnsType<BillEntry> = [
    { title: "日期", dataIndex: "occurredOn", key: "occurredOn", width: 120, sorter: true,
      sortOrder: sort.key === "occurredOn" ? sort.order : null },
    {
      title: "记账类型",
      key: "billType",
      width: 120,
      render: (_, record) => <Tag>{record.billType?.name ?? "-"}</Tag>
    },
    {
      title: "金额(元)",
      dataIndex: "amount",
      key: "amount",
      width: 120,
      sorter: true,
      sortOrder: sort.key === "amount" ? sort.order : null,
      render: (value: string) => <Typography.Text strong>{Number(value).toFixed(2)}</Typography.Text>
    },
    { title: "备注", dataIndex: "note", key: "note", width: 220 },
    {
      title: "操作",
      key: "actions",
      width: 160,
      fixed: isMobile ? undefined : "right",
      render: (_, record) => (
        <Space size="small">
          <Button size="small" icon={<EditOutlined />} onClick={() => openEditModal(record)}>
            编辑
          </Button>
          <Popconfirm
            title="确认删除这条账单？"
            onConfirm={async () => {
              try {
                await api.delete(`/bills/${record.id}`);
                message.success("删除成功");
                await loadBills(page, pageSize);
              } catch (error: unknown) {
                message.error(getErrorMessage(error));
              }
            }}
          >
            <Button size="small" danger icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      )
    }
  ];

  const exportFile = async (type: "transactions" | "summary") => {
    try {
      const [start, end] = range;
      const response = await api.get<Blob>(`/bills/export/${type}`, {
        params: {
          startDate: start.format("YYYY-MM-DD"),
          endDate: end.format("YYYY-MM-DD"),
          ...sortParams
        },
        responseType: "blob"
      });
      const filename = `${type}-${start.format("YYYYMMDD")}-${end.format("YYYYMMDD")}.xlsx`;
      const result = await saveExportedBlob(new Blob([response.data]), filename);
      if (result.nativeSaved) {
        message.success(`已保存到系统下载文件夹：${result.filename}`);
      }
    } catch (error: unknown) {
      message.error(await extractBlobErrorMessage(error, "导出失败"));
    }
  };

  return (
    <Space direction="vertical" size={20} style={{ width: "100%" }}>
      <Card className="page-card">
        <div className="page-head">
          <div>
            <Typography.Title level={3}>支出</Typography.Title>
            <Typography.Text type="secondary">支持按日期和记账类型查询，导出范围可按用户单独设置默认值。</Typography.Text>
          </div>
          <div className="ledger-actions">
            {isMobile ? (
              <MobileDateRange
                value={range}
                placeholders={["导出开始日期", "导出结束日期"]}
                onChange={(value) => {
                  if (value?.[0] && value?.[1]) {
                    setRange([value[0], value[1]]);
                  }
                }}
              />
            ) : (
              <DatePicker.RangePicker value={range} className="range-picker" onChange={(value) => value && setRange(value as [Dayjs, Dayjs])} />
            )}
            <Button block={isMobile} icon={<SettingOutlined />} onClick={openExportSettings}>
              导出默认范围
            </Button>
            <Button block={isMobile} onClick={() => void exportFile("transactions")}>
              导出流水
            </Button>
            <Button block={isMobile} onClick={() => void exportFile("summary")}>
              导出汇总
            </Button>
            <Button type="primary" block={isMobile} icon={<PlusOutlined />} onClick={openCreateModal}>
              新增账单
            </Button>
          </div>
        </div>
      </Card>

      <Card className="page-card">
        <div className="query-bar">
          {isMobile ? (
            <MobileDateRange value={queryDates} placeholders={["开始日期", "结束日期"]} onChange={(value) => setQueryDates(value)} />
          ) : (
            <DatePicker.RangePicker value={queryDates} className="range-picker" onChange={(value) => setQueryDates((value as [Dayjs | null, Dayjs | null]) ?? null)} />
          )}
          <Select
            allowClear
            placeholder="按记账类型筛选"
            className="query-select"
            value={queryTypeId}
            onChange={(value) => setQueryTypeId(value)}
            options={enabledTypes.map((item) => ({ label: item.name, value: item.id }))}
          />
          <InputNumber
            min={0}
            precision={2}
            placeholder="最小金额"
            className="query-amount"
            value={queryMinAmount}
            onChange={(value) => setQueryMinAmount(value)}
          />
          <InputNumber
            min={0}
            precision={2}
            placeholder="最大金额"
            className="query-amount"
            value={queryMaxAmount}
            onChange={(value) => setQueryMaxAmount(value)}
          />
          <Button
            type="primary"
            icon={<SearchOutlined />}
            onClick={async () => {
              setPage(1);
              await loadBills(1, pageSize, { dates: queryDates, typeId: queryTypeId, minAmount: queryMinAmount, maxAmount: queryMaxAmount });
            }}
          >
            查询
          </Button>
          <Button
            onClick={async () => {
              setQueryDates(null);
              setQueryTypeId(undefined);
              setQueryMinAmount(null);
              setQueryMaxAmount(null);
              setPage(1);
              await loadBills(1, pageSize, { dates: null, typeId: null, minAmount: null, maxAmount: null });
            }}
          >
            重置
          </Button>
        </div>

        <Table
          rowKey="id"
          loading={loading}
          dataSource={data.items}
          columns={columns}
          onChange={(_, __, sorter, extra) => {
            if (extra.action !== "sort" || Array.isArray(sorter)) return;
            const { columnKey, order } = sorter;
            setSort(order && (columnKey === "occurredOn" || columnKey === "amount")
              ? { key: columnKey, order } : { key: "occurredOn", order: "descend" });
            setPage(1);
          }}
          scroll={{ x: 780 }}
          title={() => (
            <div className="ledger-summary-row">
              <span>汇总：</span>
              <Typography.Text strong>{Number(data.summaryAmount).toFixed(2)}</Typography.Text>
            </div>
          )}
          pagination={{
            current: data.page,
            pageSize: data.pageSize,
            total: data.total,
            showSizeChanger: true,
            size: isMobile ? "small" : "default",
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPage);
              setPageSize(nextPageSize);
            }
          }}
        />
      </Card>

      <Modal
        title={editingEntry ? "编辑账单" : "新增账单"}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={submitting}
        width={isMobile ? "calc(100vw - 24px)" : 520}
      >
        <Form
          layout="vertical"
          form={form}
          onFinish={async (values) => {
            try {
              setSubmitting(true);
              const payload = {
                occurredOn: values.occurredOn.format("YYYY-MM-DD"),
                billTypeId: values.billTypeId,
                amount: values.amount,
                note: values.note
              };

              if (editingEntry) {
                await api.put(`/bills/${editingEntry.id}`, payload);
                message.success("账单更新成功");
              } else {
                await api.post("/bills", payload);
                message.success("账单新增成功");
              }

              setModalOpen(false);
              setEditingEntry(null);
              if (!editingEntry) {
                setPage(1);
                await loadBills(1, pageSize);
              } else {
                await loadBills(page, pageSize);
              }
            } catch (error: unknown) {
              message.error(getErrorMessage(error));
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <Form.Item label="日期" name="occurredOn" rules={[{ required: true, message: "请选择日期" }]}>
            <DatePicker style={{ width: "100%" }} />
          </Form.Item>
          <Form.Item label="记账类型" name="billTypeId" rules={[{ required: true, message: "请选择记账类型" }]}>
            <Select placeholder="请选择记账类型" options={enabledTypes.map((item) => ({ label: item.name, value: item.id }))} />
          </Form.Item>
          <Form.Item label="金额(元)" name="amount" rules={[{ required: true, message: "请输入金额" }]} extra="仅允许输入数字，单位为元">
            <InputNumber min={0} precision={2} style={{ width: "100%" }} placeholder="请输入金额" />
          </Form.Item>
          <Form.Item label="备注" name="note">
            <Input.TextArea rows={4} maxLength={255} placeholder="可填写备注" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="设置默认导出范围"
        open={exportSettingsOpen}
        onCancel={() => setExportSettingsOpen(false)}
        onOk={() => exportRangeForm.submit()}
        confirmLoading={savingExportSettings}
        width={isMobile ? "calc(100vw - 24px)" : 520}
        footer={(_, { OkBtn, CancelBtn }) => (
          <>
            <Button
              onClick={async () => {
                try {
                  setSavingExportSettings(true);
                  await api.put<User>("/me/export-range", {
                    exportCycleDay: null
                  });
                  setRange(getDefaultRange());
                  exportRangeForm.resetFields();
                  setExportSettingsOpen(false);
                  message.success("已恢复默认导出范围");
                  await refreshUser();
                } catch (error: unknown) {
                  message.error(getErrorMessage(error));
                } finally {
                  setSavingExportSettings(false);
                }
              }}
            >
              恢复默认
            </Button>
            <CancelBtn />
            <OkBtn />
          </>
        )}
      >
        <Form
          form={exportRangeForm}
          layout="vertical"
          onFinish={async (values) => {
            try {
              setSavingExportSettings(true);
              const payload = {
                exportCycleDay: values.exportCycleDay
              };
              const response = await api.put<User>("/me/export-range", payload);
              if (response.data.exportCycleDay) {
                const userRange = getExportRangeFromUser(response.data);
                if (userRange) {
                  setRange(userRange);
                }
              } else {
                setRange(getDefaultRange());
              }
              setExportSettingsOpen(false);
              message.success("默认导出范围已保存");
              await refreshUser();
            } catch (error: unknown) {
              message.error(getErrorMessage(error));
            } finally {
              setSavingExportSettings(false);
            }
          }}
        >
          <Form.Item
            label="每月结算日"
            name="exportCycleDay"
            rules={[{ required: true, message: "请输入每月结算日" }]}
            extra="例如设置 10，若今天是 5 月 4 日则默认导出 4 月 11 日到 5 月 4 日；若今天是 5 月 20 日则默认导出 4 月 11 日到 5 月 10 日"
          >
            <InputNumber min={1} max={31} precision={0} style={{ width: "100%" }} placeholder="请输入 1 到 31" />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
