// frontend/src/app/client/messages/page.tsx
// Client Messages — Two-pane chat with barbers, live via SSE push

'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { useRealtime } from '@/lib/useRealtime';
import { fetchWithRetry } from '@/lib/fetchWithRetry';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

interface Conversation {
  id: string;
  partnerId: string;
  partnerName: string;
  partnerAvatar: string | null;
  partnerPhone: string;
  partnerRole: string;
  lastMessage: string;
  lastMessageAt: string;
  unread: number;
}

// ============================================
// HELPER: Get Avatar URL
// ============================================
const getAvatarUrl = (avatarUrl: string | null) => {
  if (!avatarUrl) return null;
  if (avatarUrl.startsWith('http://') || avatarUrl.startsWith('https://')) {
    return avatarUrl;
  }
  return `${API_URL}${avatarUrl}`;
};

// ============================================
// AVATAR COMPONENT - Fixed sizing
// ============================================
const Avatar = ({ 
  name, 
  avatarUrl, 
  size = 'md',
  onError 
}: { 
  name: string; 
  avatarUrl: string | null; 
  size?: 'xs' | 'sm' | 'md' | 'lg';
  onError?: () => void;
}) => {
  const [imageError, setImageError] = useState(false);
  
  const sizeClasses = {
    xs: 'w-7 h-7 min-w-[1.75rem] min-h-[1.75rem] text-[10px]',
    sm: 'w-9 h-9 min-w-[2.25rem] min-h-[2.25rem] text-xs',
    md: 'w-12 h-12 min-w-[3rem] min-h-[3rem] text-sm',
    lg: 'w-16 h-16 min-w-[4rem] min-h-[4rem] text-base',
  };

  const sizeClass = sizeClasses[size] || sizeClasses.md;

  if (avatarUrl && !imageError) {
    return (
      <div className={`${sizeClass} rounded-full overflow-hidden flex-shrink-0 bg-gray-100`}>
        <img
          src={avatarUrl}
          alt={name}
          className="w-full h-full object-cover"
          style={{ 
            objectFit: 'cover',
            width: '100%',
            height: '100%',
            display: 'block',
            aspectRatio: '1/1'
          }}
          onError={() => {
            setImageError(true);
            if (onError) onError();
          }}
        />
      </div>
    );
  }

  return (
    <div className={`${sizeClass} rounded-full bg-gradient-to-br from-gold-400 to-gold-600 text-[#14110d] flex items-center justify-center font-bold flex-shrink-0`}>
      {name?.charAt(0)?.toUpperCase() || '?'}
    </div>
  );
};

export default function ClientMessagesPage() {
  const router = useRouter();
  const { t, dateLocale } = useI18n();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [barbers, setBarbers] = useState<any[]>([]);
  const [activeConv, setActiveConv] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [search, setSearch] = useState('');
  const [startModal, setStartModal] = useState(false);
  const [mobilePane, setMobilePane] = useState<'list' | 'chat'>('list');
  const [userId, setUserId] = useState<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [imageErrors, setImageErrors] = useState<Record<string, boolean>>({});

  const authHeaders = () => {
    const token = localStorage.getItem('token');
    return { 'Authorization': `Bearer ${token}` };
  };

  const handleImageError = (id: string) => {
    setImageErrors(prev => ({ ...prev, [id]: true }));
  };

  const loadUserId = useCallback(async () => {
    try {
      const token = localStorage.getItem('token');
      if (!token) {
        router.push('/login');
        return null;
      }
      const res = await fetchWithRetry(`${API_URL}/api/v1/auth/me`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      const data = await res.json();
      if (data.success) {
        setUserId(data.data.id);
        return data.data.id;
      }
      return null;
    } catch (error) {
      console.error('Error loading user ID:', error);
      return null;
    }
  }, [router]);

  const fetchConversations = useCallback(async (silent = false) => {
    try {
      const token = localStorage.getItem('token');
      if (!token) {
        if (!silent) router.push('/login');
        return;
      }
      const res = await fetchWithRetry(`${API_URL}/api/v1/messages/conversations`, {
        headers: { 'Authorization': `Bearer ${token}` },
        cache: 'no-store',
      });
      const data = await res.json();
      if (data.success) {
        setConversations(data.data || []);
        if (!silent) setLoading(false);
      }
    } catch (error) {
      console.error('Error fetching conversations:', error);
      if (!silent) setLoading(false);
    }
  }, [router]);

  const fetchMessages = useCallback(async (convId: string) => {
    try {
      const token = localStorage.getItem('token');
      const res = await fetchWithRetry(`${API_URL}/api/v1/messages/${convId}`, {
        headers: { 'Authorization': `Bearer ${token}` },
        cache: 'no-store',
      });
      const data = await res.json();
      if (data.success) {
        setMessages(data.data || []);
      }
    } catch (error) {
      console.error('Error fetching messages:', error);
    }
  }, []);

  useEffect(() => {
    const init = async () => {
      const id = await loadUserId();
      if (id) {
        await fetchConversations();
      }
    };
    init();
  }, [loadUserId, fetchConversations]);

  // Real-time: new messages push instantly — no polling.
  useRealtime(
    ['message:new'],
    () => {
      fetchConversations(true);
      if (activeConv) {
        fetchMessages(activeConv.id);
      }
    },
    { pollMs: 60000 } // fallback only if the SSE stream drops
  );

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);

  useEffect(() => {
    if (activeConv && mobilePane === 'chat') {
      setTimeout(() => {
        inputRef.current?.focus();
      }, 300);
    }
  }, [activeConv, mobilePane]);

  const openConversation = (conv: Conversation) => {
    setActiveConv(conv);
    setMobilePane('chat');
    fetchMessages(conv.id);
    setConversations((prev) => prev.map((c) => (c.id === conv.id ? { ...c, unread: 0 } : c)));
    // Mark the conversation read on the server so the nav unread badge clears
    // (the backend broadcasts message:read → PortalShell refreshes the badge).
    fetch(`${API_URL}/api/v1/messages/conversation/${conv.id}/read`, {
      method: 'PUT',
      headers: authHeaders(),
    }).catch(() => {});
  };

  const handleSend = async () => {
    const text = input.trim();
    if (!text || !activeConv) return;
    setSending(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/messages`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversation_id: activeConv.id, content: text }),
      });
      const data = await res.json();
      if (data.success) {
        setInput('');
        await fetchMessages(activeConv.id);
        fetchConversations(true);
      }
    } catch (error) {
      console.error('Error sending message:', error);
    } finally {
      setSending(false);
    }
  };

  // One tap starts one conversation. The modal closes on the first tap, but a
  // second tap can still land before the POST finishes and greet twice.
  const chatStarts = useRef<Set<string>>(new Set());

  const startChat = async (barber: any) => {
    if (chatStarts.current.has(barber.id)) return;
    chatStarts.current.add(barber.id);
    setStartModal(false);
    setMobilePane('chat');
    try {
      const res = await fetch(`${API_URL}/api/v1/messages`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        // The first line is written by the app, so it is in the client's own
        // language — the `msg.hello` string the empty state already shows.
        body: JSON.stringify({ receiver_id: barber.id, content: t('msg.hello') }),
      });
      const data = await res.json();
      if (data.success && data.data) {
        const msg = data.data;
        setInput('');
        const newConv: Conversation = {
          id: msg.conversation_id,
          partnerId: barber.id,
          partnerName: barber.name || t('auth.barber'),
          partnerAvatar: barber.avatar_url || null,
          partnerPhone: barber.phone || '',
          partnerRole: 'barber',
          lastMessage: t('msg.hello'),
          lastMessageAt: new Date().toISOString(),
          unread: 0,
        };
        setActiveConv(newConv);
        await fetchMessages(msg.conversation_id);
        fetchConversations(true);
      }
    } catch (error) {
      console.error('Error starting chat:', error);
    } finally {
      chatStarts.current.delete(barber.id);
    }
  };

  const fetchBarbers = async () => {
    try {
      const res = await fetchWithRetry(`${API_URL}/api/v1/messages/barbers/all`, {
        headers: authHeaders(),
        cache: 'no-store',
      });
      const data = await res.json();
      if (data.success) setBarbers(data.data || []);
    } catch (error) {
      console.error('Error fetching barbers:', error);
    }
  };

  const openStartModal = () => {
    setStartModal(true);
    fetchBarbers();
  };

  const formatTime = (iso: string) => {
    if (!iso) return '';
    return new Date(iso).toLocaleTimeString(dateLocale, { hour: '2-digit', minute: '2-digit' });
  };

  const filteredConversations = conversations.filter((c) =>
    c.partnerName?.toLowerCase().includes(search.toLowerCase())
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-gold-200 border-t-gold-600 rounded-full animate-spin mx-auto" />
          <p className="text-gray-500 mt-4 font-medium">{t('msg.loading')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-[calc(100dvh-130px)] min-h-[420px] rounded-2xl overflow-hidden border border-gray-200/70 bg-white shadow-[var(--shadow-card)]">
      <div className="flex flex-1 overflow-hidden">
        {/* ============ Conversation List ============ */}
        <div className={`${mobilePane === 'list' ? 'flex' : 'hidden'} md:flex flex-col w-full md:w-[320px] border-r border-gray-100 flex-shrink-0`}>
          <div className="p-4 border-b border-gray-100">
            <div className="relative">
              <svg className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('msg.search')}
                className="w-full pl-10 pr-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-gold-500 focus:border-transparent"
              />
            </div>
            <button onClick={openStartModal} className="w-full mt-3 px-4 py-2.5 bg-gold-600 text-white rounded-xl font-medium hover:bg-gold-700 transition-colors flex items-center justify-center gap-2">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
              {t('msg.newMessage')}
            </button>
          </div>

          <div className="flex-1 overflow-y-auto">
            {filteredConversations.length === 0 ? (
              <div className="p-8 text-center">
                <div className="w-14 h-14 rounded-2xl bg-gold-50 text-gold-600 flex items-center justify-center mx-auto">
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" /></svg>
                </div>
                <p className="text-sm font-medium text-gray-600 mt-3">{t('msg.noConversations')}</p>
                <p className="text-xs text-gray-400 mt-1">{t('msg.clientEmptySub')}</p>
              </div>
            ) : (
              filteredConversations.map((conv) => {
                const avatarUrl = getAvatarUrl(conv.partnerAvatar);
                const isActive = activeConv?.id === conv.id;
                const hasError = imageErrors[conv.id];
                const showImage = avatarUrl && !hasError;
                
                return (
                  <button
                    key={conv.id}
                    onClick={() => openConversation(conv)}
                    className={`w-full flex items-center gap-3 px-4 py-3 text-left transition-colors border-b border-gray-50 ${
                      isActive ? 'bg-gradient-to-r from-gold-50 to-gold-100/60' : 'hover:bg-gray-50'
                    }`}
                  >
                    <div className="relative shrink-0">
                      <div className="w-7 h-7 rounded-full overflow-hidden bg-gray-100 flex-shrink-0">
                        {showImage ? (
                          <img
                            src={avatarUrl}
                            alt={conv.partnerName}
                            className="w-full h-full object-cover"
                            style={{ 
                              objectFit: 'cover',
                              width: '100%',
                              height: '100%',
                              display: 'block',
                              aspectRatio: '1/1'
                            }}
                            onError={() => handleImageError(conv.id)}
                          />
                        ) : (
                          <div className="w-full h-full bg-gradient-to-br from-gold-400 to-gold-600 text-[#14110d] flex items-center justify-center font-bold text-[10px]">
                            {conv.partnerName?.charAt(0)?.toUpperCase() || 'B'}
                          </div>
                        )}
                      </div>
                      <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-white" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between">
                        <p className="font-semibold text-gray-900 text-sm truncate">{conv.partnerName}</p>
                        <span className="text-[10px] text-gray-400 shrink-0 ml-2">{formatTime(conv.lastMessageAt)}</span>
                      </div>
                      <div className="flex items-center justify-between mt-0.5">
                        <p className="text-xs text-gray-500 truncate">{conv.lastMessage || t('msg.sayHello')}</p>
                        {conv.unread > 0 && (
                          <span className="ml-2 min-w-[18px] h-[18px] px-1.5 rounded-full bg-gold-600 text-white text-[10px] font-bold flex items-center justify-center">
                            {conv.unread}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* ============ Chat Pane ============ */}
        {/* No conversation open — same `msg-empty` surface as the barber pane
            (see globals.css): one aura per portal accent, not the old
            `from-gold-50/40 to-amber-50/30` two-ramp gradient that went
            near-white in one corner in dark mode. */}
        <div className={`${mobilePane === 'chat' ? 'flex' : 'hidden'} md:flex flex-col flex-1 min-w-0`}>
          {!activeConv ? (
            <div className="msg-empty flex-1 flex flex-col items-center justify-center p-8 text-center">
              <div className="w-20 h-20 rounded-3xl bg-white border border-gold-100 text-gold-600 flex items-center justify-center shadow-sm">
                <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" /></svg>
              </div>
              <p className="text-lg font-bold text-gray-900 mt-5">{t('msg.emptyTitle')}</p>
              <p className="text-sm text-gray-400 mt-1 max-w-xs">{t('msg.emptySub2')}</p>
              <button onClick={openStartModal} className="mt-5 px-5 py-2.5 bg-gold-600 text-white rounded-xl font-medium hover:bg-gold-700 transition-colors flex items-center gap-2">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
                {t('msg.newMessage')}
              </button>
            </div>
          ) : (
            <>
              {/* Chat Header */}
              <div className="flex items-center gap-2.5 px-4 py-2 border-b border-gray-100 bg-white shrink-0">
                <button
                  onClick={() => setMobilePane('list')}
                  className="md:hidden text-gray-500 p-1"
                  aria-label={t('common.backToConversations')}
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
                </button>
                
                <div className="relative">
                  <Avatar
                    name={activeConv.partnerName}
                    avatarUrl={getAvatarUrl(activeConv.partnerAvatar)}
                    size="xs"
                  />
                  <span className="absolute bottom-0 right-0 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-white" />
                </div>
                
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-gray-900 text-sm truncate">{activeConv.partnerName}</p>
                </div>
              </div>

              {/* Messages - Smaller on mobile */}
              <div className="flex-1 overflow-y-auto p-3 md:p-4 space-y-2 md:space-y-3 bg-gray-50/50">
                {messages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center">
                    <svg className="w-7 h-7 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" /></svg>
                    <p className="text-sm text-gray-400 mt-2">{t('msg.noMessages')}</p>
                  </div>
                ) : (
                  messages.map((msg: any) => {
                    const isMine = msg.sender_id === userId;
                    return (
                      <div 
                        key={msg.id} 
                        className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}
                        dir="ltr"
                      >
                        <div
                          className={`max-w-[80%] md:max-w-[75%] px-3 md:px-4 py-2 md:py-2.5 rounded-2xl text-sm leading-relaxed shadow-sm ${
                            isMine
                              ? 'bg-gradient-to-r from-gold-500 to-gold-600 text-[#14110d] rounded-br-md'
                              : 'bg-white border border-gray-100 text-gray-800 rounded-bl-md'
                          }`}
                        >
                          <p className="whitespace-pre-wrap break-words text-sm md:text-base">{msg.content}</p>
                          <p className={`text-[9px] md:text-[10px] mt-0.5 md:mt-1 ${isMine ? 'text-gold-100/80' : 'text-gray-400'}`}>
                            {formatTime(msg.created_at)}
                          </p>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={chatEndRef} />
              </div>

              {/* Chat Input - Smaller on mobile */}
              <div className="p-2 md:p-3 border-t border-gray-100 bg-white shrink-0">
                <div className="flex items-end gap-1.5 md:gap-2">
                  <textarea
                    ref={inputRef}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleSend();
                      }
                    }}
                    placeholder={t('msg.typeMessage')}
                    rows={1}
                    className="flex-1 px-3 md:px-4 py-2 md:py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-sm md:text-base text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-gold-500 focus:border-transparent transition-all resize-none min-h-[38px] md:min-h-[50px] max-h-24 md:max-h-32"
                  />
                  <button
                    onClick={handleSend}
                    disabled={sending || !input.trim()}
                    aria-label={t('common.send')}
                    className="px-3 md:px-4 py-2 md:py-2.5 bg-gold-600 text-white rounded-xl font-medium hover:bg-gold-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed h-[38px] md:h-[50px] flex items-center justify-center"
                  >
                    <svg className="w-4 h-4 md:w-5 md:h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" /></svg>
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* ============ New Conversation Modal ============ */}
      {startModal && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl max-w-md w-full max-h-[90vh] overflow-y-auto p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-5">
              <div>
                <h3 className="text-xl font-bold text-gray-900">{t('msg.newMessage')}</h3>
                <p className="text-xs text-gray-400 mt-0.5">{t('msg.pickBarber')}</p>
              </div>
              <button
                onClick={() => setStartModal(false)}
                className="w-9 h-9 flex items-center justify-center rounded-xl bg-gray-100 text-gray-500 hover:bg-gray-200 transition-colors"
                aria-label={t('common.close')}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>

            {barbers.length === 0 ? (
              <div className="text-center py-12">
                <div className="w-14 h-14 rounded-2xl bg-gold-50 text-gold-600 flex items-center justify-center mx-auto">
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
                </div>
                <p className="text-sm font-medium text-gray-600 mt-3">{t('msg.noBarbers')}</p>
                <p className="text-xs text-gray-400 mt-1">{t('msg.noBarbersSub')}</p>
              </div>
            ) : (
              <div className="space-y-1 max-h-96 overflow-y-auto">
                {barbers.map((barber) => {
                  const avatarUrl = getAvatarUrl(barber.avatar_url);
                  return (
                    <button
                      key={barber.id}
                      onClick={() => startChat(barber)}
                      className="w-full flex items-center gap-3 p-3 rounded-xl hover:bg-gold-50 transition-colors text-left"
                    >
                      <Avatar
                        name={barber.name}
                        avatarUrl={avatarUrl}
                        size="sm"
                      />
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold text-gray-900 text-sm">{barber.name}</p>
                        <p className="ltr-run text-xs text-gray-400 truncate">{barber.phone || barber.email}</p>
                      </div>
                      <span className="text-gold-600">
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" /></svg>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}