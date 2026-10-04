// frontend/src/components/AvatarUpload.tsx
// Reusable avatar upload component for all user roles

'use client';

import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '@/lib/i18n';
import { translateApiError } from '@/lib/translateError';
import ConfirmDialog from '@/components/ConfirmDialog';

interface AvatarUploadProps {
  currentAvatar?: string | null;
  userName?: string;
  onUploadSuccess: (avatarUrl: string) => void;
  onDeleteSuccess: () => void;
  size?: 'small' | 'medium' | 'large' | 'xl';
  token: string;
}

export default function AvatarUpload({
  currentAvatar,
  userName,
  onUploadSuccess,
  onDeleteSuccess,
  size = 'large',
  token,
}: AvatarUploadProps) {
  const { t } = useI18n();
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showMenu, setShowMenu] = useState(false);
  const [avatar, setAvatar] = useState<string | null>(currentAvatar || null);
  const [cacheBust] = useState(() => Date.now());
  const [imageExists, setImageExists] = useState<boolean>(true);
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number } | null>(null);
  
  const [showConfirm, setShowConfirm] = useState(false);
  const [confirmMessage, setConfirmMessage] = useState('');
  const [confirmAction, setConfirmAction] = useState<'upload' | 'delete' | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  
  const fileInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const avatarRef = useRef<HTMLDivElement>(null);
  const [isMounted, setIsMounted] = useState(false);

  const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000';

  useEffect(() => {
    setIsMounted(true);
    return () => setIsMounted(false);
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setShowMenu(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  useEffect(() => {
    setAvatar(currentAvatar || null);
    setImageExists(true);
  }, [currentAvatar]);

  const calculateMenuPosition = () => {
    if (avatarRef.current) {
      const rect = avatarRef.current.getBoundingClientRect();
      const top = rect.bottom + window.scrollY + 8;
      const left = rect.left + window.scrollX + rect.width / 2;
      setMenuPosition({ top, left });
    }
  };

  const handleAvatarClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!showMenu) {
      calculateMenuPosition();
    }
    setShowMenu(!showMenu);
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      setError(t('profile.avatarTooLarge'));
      return;
    }

    const allowedTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (!allowedTypes.includes(file.type)) {
      setError(t('profile.avatarBadType'));
      return;
    }

    setError(null);
    setPreview(URL.createObjectURL(file));
    uploadAvatar(file);
  };

  const uploadAvatar = async (file: File) => {
    setUploading(true);
    setError(null);

    try {
      const formData = new FormData();
      formData.append('avatar', file);

      const response = await fetch(`${API_URL}/api/v1/auth/avatar`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
        },
        body: formData,
      });

      const data = await response.json();

      if (data.success) {
        setPreview(null);
        setAvatar(data.data.avatar_url);
        setImageExists(true);
        onUploadSuccess(data.data.avatar_url);
        
        const storedUser = localStorage.getItem('user');
        if (storedUser) {
          const user = JSON.parse(storedUser);
          user.avatar_url = data.data.avatar_url;
          localStorage.setItem('user', JSON.stringify(user));
        }
        
        setConfirmMessage('✅ Profile picture uploaded successfully!');
        setConfirmAction('upload');
        setShowConfirm(true);
        setShowMenu(false);
      } else {
        setError(translateApiError(t, data, 'profile.avatarUploadFailed'));
      }
    } catch (error) {
      console.error('Upload error:', error);
      setError(t('profile.avatarUploadFailed'));
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteAvatar = async () => {
    setDeleting(true);
    setError(null);

    try {
      const response = await fetch(`${API_URL}/api/v1/auth/avatar`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${token}`,
        },
      });

      const data = await response.json();

      if (data.success) {
        setPreview(null);
        setAvatar(null);
        setImageExists(false);
        onDeleteSuccess();
        
        const storedUser = localStorage.getItem('user');
        if (storedUser) {
          const user = JSON.parse(storedUser);
          user.avatar_url = null;
          localStorage.setItem('user', JSON.stringify(user));
        }
        
        setConfirmMessage('🗑️ Profile picture removed successfully!');
        setConfirmAction('delete');
        setShowConfirm(true);
        setShowMenu(false);
      } else {
        setError(translateApiError(t, data, 'profile.avatarDeleteFailed'));
      }
    } catch (error) {
      console.error('Delete error:', error);
      setError(t('profile.avatarDeleteFailed'));
    } finally {
      setDeleting(false);
      // The dialog did its job either way — a failure is reported by the
      // component's own error line, not by a permanently blocked overlay.
      setConfirmRemove(false);
    }
  };

  const handleConfirm = () => {
    setShowConfirm(false);
    window.location.reload();
  };

  const getInitials = () => {
    if (!userName) return '?';
    return userName.charAt(0).toUpperCase();
  };

  const getAvatarUrl = () => {
    if (preview) return preview;
    if (!avatar || !imageExists) return null;
    if (avatar.startsWith('http://') || avatar.startsWith('https://')) {
      return avatar;
    }
    return `${API_URL}${avatar}?t=${cacheBust}`;
  };

  const displayAvatar = getAvatarUrl();

  const getContainerSize = () => {
    const sizes: Record<string, string> = {
      small: 'w-12 h-12',
      medium: 'w-16 h-16',
      large: 'w-20 h-20',
      xl: 'w-24 h-24',
    };
    return sizes[size] || sizes.large;
  };

  const getTextSize = () => {
    const sizes: Record<string, string> = {
      small: 'text-lg',
      medium: 'text-xl',
      large: 'text-2xl',
      xl: 'text-3xl',
    };
    return sizes[size] || sizes.large;
  };

  const containerSize = getContainerSize();
  const textSize = getTextSize();

  const MenuPortal = () => {
    if (!showMenu || !menuPosition || !isMounted) return null;
    
    return createPortal(
      <div 
        ref={menuRef}
        className="fixed bg-white rounded-xl shadow-2xl border border-gray-200 p-2 min-w-[220px] z-[9999]"
        style={{
          top: menuPosition.top,
          left: menuPosition.left,
          transform: 'translateX(-50%)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={() => {
            fileInputRef.current?.click();
            setShowMenu(false);
          }}
          disabled={uploading}
          className="w-full flex items-center gap-3 px-4 py-3 text-sm text-gray-700 hover:bg-gray-50 rounded-lg transition-colors disabled:opacity-50"
        >
          <span className="text-xl">📷</span>
          <span>{uploading ? t('profile.uploading') : t('profile.changePhoto')}</span>
        </button>

        {avatar && imageExists && (
          <button
            onClick={() => {
              setShowMenu(false);
              setConfirmRemove(true);
            }}
            disabled={deleting}
            className="w-full flex items-center gap-3 px-4 py-3 text-sm text-red-600 hover:bg-red-50 rounded-lg transition-colors disabled:opacity-50 border-t border-gray-100 mt-1 pt-2"
          >
            <span className="text-xl">🗑️</span>
            <span>{deleting ? t('profile.deleting') : t('profile.removePhoto')}</span>
          </button>
        )}

        <button
          onClick={() => setShowMenu(false)}
          className="w-full flex items-center gap-3 px-4 py-3 text-sm text-gray-400 hover:bg-gray-50 rounded-lg transition-colors border-t border-gray-100 mt-1 pt-2"
        >
          <span className="text-xl">✕</span>
          <span>{t('common.cancel')}</span>
        </button>
      </div>,
      document.body
    );
  };

  const ConfirmModal = () => {
    if (!showConfirm || !isMounted) return null;
    
    return createPortal(
      <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[10000] p-4">
        <div className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-xl text-center">
          <div className="text-4xl mb-3">
            {confirmAction === 'upload' ? '📸' : '🗑️'}
          </div>
          <h3 className="text-xl font-semibold text-gray-900 mb-2">
            {confirmAction === 'upload' ? 'Upload Complete!' : 'Removed!'}
          </h3>
          <p className="text-sm text-gray-600 mb-6">
            {confirmMessage}
          </p>
          <button
            onClick={handleConfirm}
            className="w-full py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors"
          >
            ✅ OK, Refresh Page
          </button>
        </div>
      </div>,
      document.body
    );
  };

  return (
    <>
      <div className="relative inline-block">
        {/* Avatar Display - Click to toggle menu */}
        <div 
          ref={avatarRef}
          className="relative group cursor-pointer"
          onClick={handleAvatarClick}
        >
          {displayAvatar ? (
            <div className={`${containerSize} rounded-full overflow-hidden border-2 border-gray-200 hover:border-blue-400 transition-colors flex-shrink-0`}>
              <img
                src={displayAvatar}
                alt={userName || 'Avatar'}
                className="w-full h-full object-cover"
                style={{ 
                  objectFit: 'cover',
                  width: '100%',
                  height: '100%',
                  display: 'block'
                }}
                onError={() => {
                  setImageExists(false);
                  setAvatar(null);
                }}
              />
            </div>
          ) : (
            <div
              className={`${containerSize} rounded-full bg-gradient-to-br from-blue-400 to-blue-600 flex items-center justify-center text-white font-bold border-2 border-gray-200 hover:border-blue-400 transition-colors flex-shrink-0 ${textSize}`}
            >
              {getInitials()}
            </div>
          )}

          {/* Edit Badge - Always visible on hover */}
          <div className="absolute inset-0 rounded-full bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
            <span className="text-white text-xs font-medium bg-black/60 px-3 py-1.5 rounded-full">
              ✏️ {t('common.edit')}
            </span>
          </div>
        </div>

        {/* Hidden File Input */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/gif,image/webp"
          onChange={handleFileSelect}
          className="hidden"
        />

        {/* Error Message */}
        {error && (
          <div className="absolute top-full left-1/2 -translate-x-1/2 mt-2 p-2 bg-red-50 border border-red-200 rounded-lg text-red-600 text-xs z-[9999] whitespace-nowrap">
            ❌ {error}
          </div>
        )}

        {/* Loading Spinner Overlay */}
        {(uploading || deleting) && (
          <div className="absolute inset-0 rounded-full bg-black/30 flex items-center justify-center">
            <div className="w-6 h-6 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
          </div>
        )}
      </div>

      {/* Portals */}
      <MenuPortal />
      <ConfirmModal />
      <ConfirmDialog
        open={confirmRemove}
        danger
        title={t('profile.removePhoto')}
        message={t('profile.removePhotoConfirm')}
        busy={deleting}
        onCancel={() => setConfirmRemove(false)}
        onConfirm={handleDeleteAvatar}
      />
    </>
  );
}