'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Plus, Trash2, Pencil, MessagesSquare, SendHorizonal, AlertTriangle, Bot, User,
} from 'lucide-react';
import { Button, Modal, Select, Empty, InlineError } from '@/components/ui';
import { api } from '@/lib/api';

interface ModelInfo {
  id: string;
  slug: string;
  name: string;
  contextWindow: number;
  provider: { slug: string; name: string };
}

interface Session {
  id: string;
  title: string;
  lastMessageAt: string;
  model: { slug: string; name: string; provider: { slug: string; name: string } };
  _count?: { messages: number };
}

interface ChatMessage {
  id: string;
  role: 'SYSTEM' | 'USER' | 'ASSISTANT';
  content: string;
  tokensIn: number | null;
  tokensOut: number | null;
  latencyMs: number | null;
  error: string | null;
  createdAt: string;
}

export default function PlaygroundPage() {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');

  const [newOpen, setNewOpen] = useState(false);
  const [modelId, setModelId] = useState('');
  const [creating, setCreating] = useState(false);

  const [renameTarget, setRenameTarget] = useState<Session | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.get('/models').then(({ data }) => {
      setModels(data);
      if (data.length > 0) setModelId(data[0].id);
    });
  }, []);

  const loadSessions = useCallback(async () => {
    const { data } = await api.get('/chat/sessions');
    setSessions(data);
    return data as Session[];
  }, []);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  const loadMessages = useCallback(async (sessionId: string) => {
    const { data } = await api.get(`/chat/sessions/${sessionId}/messages`);
    setMessages(data);
  }, []);

  useEffect(() => {
    if (activeId) loadMessages(activeId);
  }, [activeId, loadMessages]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, sending]);

  const createSession = async () => {
    if (!modelId) return;
    setCreating(true);
    try {
      const { data } = await api.post('/chat/sessions', { modelId });
      const all = await loadSessions();
      setActiveId(data.id);
      setMessages([]);
      setNewOpen(false);
      void all;
    } finally {
      setCreating(false);
    }
  };

  const removeSession = async (s: Session) => {
    if (!confirm(`删除会话「${s.title}」？消息将一并删除。`)) return;
    await api.delete(`/chat/sessions/${s.id}`);
    if (activeId === s.id) {
      setActiveId(null);
      setMessages([]);
    }
    loadSessions();
  };

  const submitRename = async () => {
    if (!renameTarget || !renameValue.trim()) return;
    await api.patch(`/chat/sessions/${renameTarget.id}`, { title: renameValue.trim() });
    setRenameTarget(null);
    loadSessions();
  };

  const send = async () => {
    const content = draft.trim();
    if (!content || !activeId || sending) return;
    setSending(true);
    setSendError('');
    setDraft('');
    try {
      await api.post(`/chat/sessions/${activeId}/messages`, { content });
      await Promise.all([loadMessages(activeId), loadSessions()]);
    } catch (e: any) {
      // 后端在失败时也会把错误消息落库；刷新消息流展示留痕
      await loadMessages(activeId).catch(() => {});
      setSendError(e.response?.data?.message || '模型调用失败');
    } finally {
      setSending(false);
    }
  };

  const active = sessions.find((s) => s.id === activeId) ?? null;

  return (
    <div className="flex h-screen bg-slate-50">
      {/* 左：会话列表 */}
      <div className="w-72 shrink-0 bg-white border-r border-slate-200 flex flex-col">
        <div className="p-3 border-b border-slate-200">
          <Button className="w-full" onClick={() => setNewOpen(true)}>
            <Plus className="w-4 h-4" /> 新建会话
          </Button>
        </div>
        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {sessions.length === 0 && (
            <p className="text-xs text-slate-400 text-center py-8">还没有会话</p>
          )}
          {sessions.map((s) => (
            <div
              key={s.id}
              className={`group flex items-center gap-1 rounded-lg px-2.5 py-2 cursor-pointer text-sm ${
                s.id === activeId ? 'bg-emerald-50 text-emerald-900' : 'text-slate-700 hover:bg-slate-100'
              }`}
              onClick={() => setActiveId(s.id)}
            >
              <MessagesSquare className="w-4 h-4 shrink-0 text-slate-400" />
              <div className="min-w-0 flex-1">
                <div className="truncate">{s.title}</div>
                <div className="text-[11px] text-slate-400 truncate">
                  {s.model.provider.name} · {s.model.name}
                </div>
              </div>
              <div className="hidden group-hover:flex items-center gap-0.5">
                <button
                  className="p-1 text-slate-400 hover:text-slate-700"
                  onClick={(e) => {
                    e.stopPropagation();
                    setRenameTarget(s);
                    setRenameValue(s.title);
                  }}
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  className="p-1 text-slate-400 hover:text-red-600"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeSession(s);
                  }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 右：对话区 */}
      <div className="flex-1 flex flex-col min-w-0">
        {!active ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <div className="w-full max-w-md">
              <Empty text="选择左侧会话，或新建一个会话开始对话" />
            </div>
          </div>
        ) : (
          <>
            <div className="px-5 py-3 border-b border-slate-200 bg-white">
              <div className="text-sm font-semibold text-slate-800 truncate">{active.title}</div>
              <div className="text-xs text-slate-400">
                {active.model.provider.name} / {active.model.name}
              </div>
            </div>

            <div ref={scrollRef} className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              {messages
                .filter((m) => m.role !== 'SYSTEM')
                .map((m) => (
                  <div key={m.id} className="flex gap-3">
                    <div
                      className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${
                        m.role === 'USER' ? 'bg-blue-100 text-blue-700' : 'bg-emerald-100 text-emerald-700'
                      }`}
                    >
                      {m.role === 'USER' ? <User className="w-4 h-4" /> : <Bot className="w-4 h-4" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div
                        className={`rounded-xl px-3.5 py-2.5 text-sm whitespace-pre-wrap break-words ${
                          m.error
                            ? 'bg-red-50 border border-red-200 text-red-800'
                            : m.role === 'USER'
                              ? 'bg-blue-50 text-slate-800'
                              : 'bg-white border border-slate-200 text-slate-800'
                        }`}
                      >
                        {m.error && (
                          <div className="flex items-center gap-1.5 text-xs font-medium text-red-600 mb-1">
                            <AlertTriangle className="w-3.5 h-3.5" /> 调用失败
                          </div>
                        )}
                        {m.content}
                      </div>
                      {m.role === 'ASSISTANT' && (
                        <div className="text-[11px] text-slate-400 mt-1">
                          {m.error ? '失败留痕' : '成功'}
                          {m.latencyMs != null && ` · ${(m.latencyMs / 1000).toFixed(1)}s`}
                          {m.tokensIn != null && ` · ↑${m.tokensIn} ↓${m.tokensOut}`}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              {sending && (
                <div className="flex gap-3">
                  <div className="w-7 h-7 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                    <Bot className="w-4 h-4" />
                  </div>
                  <div className="rounded-xl px-3.5 py-2.5 text-sm text-slate-400 bg-white border border-slate-200">
                    模型思考中…（最多等待 60 秒）
                  </div>
                </div>
              )}
            </div>

            <div className="border-t border-slate-200 bg-white p-3">
              {sendError && (
                <div className="mb-2">
                  <InlineError message={sendError} />
                </div>
              )}
              <div className="flex gap-2 items-end">
                <textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      send();
                    }
                  }}
                  rows={2}
                  placeholder="输入消息，Enter 发送 / Shift+Enter 换行"
                  className="flex-1 resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
                />
                <Button onClick={send} disabled={sending || !draft.trim()}>
                  <SendHorizonal className="w-4 h-4" /> 发送
                </Button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* 新建会话 */}
      <Modal open={newOpen} onClose={() => setNewOpen(false)} title="新建会话">
        <div className="space-y-4">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-600">选择模型</span>
            <Select value={modelId} onChange={(e) => setModelId(e.target.value)}>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.provider.name} / {m.name}（{m.slug}）
                </option>
              ))}
            </Select>
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setNewOpen(false)}>取消</Button>
            <Button onClick={createSession} disabled={creating || !modelId}>
              {creating ? '创建中…' : '创建并开始'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* 重命名 */}
      <Modal open={!!renameTarget} onClose={() => setRenameTarget(null)} title="重命名会话">
        <div className="space-y-4">
          <input
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
            maxLength={60}
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRenameTarget(null)}>取消</Button>
            <Button onClick={submitRename}>保存</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
