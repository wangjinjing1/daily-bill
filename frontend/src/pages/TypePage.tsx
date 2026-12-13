import { DeleteOutlined, EditOutlined, PlusOutlined } from "@ant-design/icons";
import { Button, Card, Form, Grid, Input, InputNumber, Modal, Popconfirm, Space, Switch, Table, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useEffect, useState } from "react";
import { api } from "../api";
import { BillType } from "../types";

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

export function TypePage({ endpoint = "/types", title = "记账类型" }: { endpoint?: string; title?: string }) {
  const [form] = Form.useForm();
  const screens = Grid.useBreakpoint();
  const isMobile = !screens.md;
  const [data, setData] = useState<BillType[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<BillType | null>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const response = await api.get<BillType[]>(endpoint);
      setData(response.data);
    } catch (error) {
      message.error(getErrorMessage(error));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [endpoint]);

  const columns: ColumnsType<BillType> = [
    { title: "名称", dataIndex: "name", key: "name" },
    { title: "排序", dataIndex: "sortOrder", key: "sortOrder", width: 120 },
    {
      title: "状态",
      dataIndex: "enabled",
      key: "enabled",
      render: (value: boolean) => (value ? <Tag color="green">启用</Tag> : <Tag>禁用</Tag>)
    },
    {
      title: "操作",
      key: "actions",
      render: (_, record) => (
        <Space>
          <Button
            icon={<EditOutlined />}
            onClick={() => {
              setEditing(record);
              form.setFieldsValue(record);
              setOpen(true);
            }}
          >
            编辑
          </Button>
          <Popconfirm
            title="确认删除该项目？"
            onConfirm={async () => {
              try {
                await api.delete(`${endpoint}/${record.id}`);
                message.success("删除成功");
                await loadData();
              } catch (error: unknown) {
                message.error(getErrorMessage(error));
              }
            }}
          >
            <Button danger icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      )
    }
  ];

  return (
    <Card className="page-card">
      <div className="page-head">
        <div>
          <Typography.Title level={3}>{title}</Typography.Title>
        </div>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => {
            setEditing(null);
            form.resetFields();
            form.setFieldsValue({ enabled: true });
            setOpen(true);
          }}
        >
          新增{title === "银行管理" ? "银行" : "类型"}
        </Button>
      </div>

      <Table rowKey="id" loading={loading} dataSource={data} columns={columns} pagination={false} scroll={{ x: 560 }} />

      <Modal
        title={(editing ? "编辑" : "新增") + (title === "银行管理" ? "银行" : title)}
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => form.submit()}
        width={isMobile ? "calc(100vw - 24px)" : 520}
      >
        <Form
          layout="vertical"
          form={form}
          onFinish={async (values) => {
            try {
              if (editing) {
                await api.put(`${endpoint}/${editing.id}`, values);
              } else {
                await api.post(endpoint, values);
              }
              message.success("保存成功");
              setOpen(false);
              await loadData();
            } catch (error: unknown) {
              message.error(getErrorMessage(error));
            }
          }}
        >
          <Form.Item label="名称" name="name" rules={[{ required: true, message: "请输入名称" }]}>
            <Input />
          </Form.Item>
          {editing && <Form.Item label="排序" name="sortOrder">
            <InputNumber precision={0} style={{ width: "100%" }} />
          </Form.Item>}
          <Form.Item label="启用状态" name="enabled" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
