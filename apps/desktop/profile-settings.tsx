import { useRef, useState, type ChangeEvent } from "react";
import { MaskIcon } from "./mask-icon";

export type LocalProfile = {
  nickname: string;
  avatar: string;
};

function cropAvatar(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("read-failed"));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("decode-failed"));
      image.onload = () => {
        try {
          const width = image.naturalWidth;
          const height = image.naturalHeight;
          const side = Math.min(width, height);
          if (!side) {
            resolve(String(reader.result));
            return;
          }
          const canvas = document.createElement("canvas");
          canvas.width = 256;
          canvas.height = 256;
          const context = canvas.getContext("2d");
          if (!context) {
            resolve(String(reader.result));
            return;
          }
          context.drawImage(
            image,
            (width - side) / 2,
            (height - side) / 2,
            side,
            side,
            0,
            0,
            256,
            256,
          );
          resolve(canvas.toDataURL("image/png"));
        } catch {
          reject(new Error("encode-failed"));
        }
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

/**
 * 设置 · 个人主页：个人信息 / 我的画像。
 * 个人信息按蓝湖「个人资料」样式：居中 80×80 淡紫圆头像 + 右下角 26×26 紫色「+」角标，
 * 昵称标签 13px 灰字 + 460 宽输入框（36 高 / 圆角 8 / #ddd），底部通栏 #4338ca 保存按钮。
 */
export function ProfileSettingsPanel({
  username,
  nickname,
  avatar,
  onSave,
}: {
  username: string;
  nickname: string;
  avatar: string;
  onSave: (value: LocalProfile) => void;
}) {
  const [tab, setTab] = useState<"info" | "portrait">("info");
  const savedName = nickname || username;
  const [draftName, setDraftName] = useState(savedName);
  const [draftAvatar, setDraftAvatar] = useState(avatar);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const trimmed = draftName.trim();
  const dirty = trimmed !== savedName || draftAvatar !== avatar;
  const canSave = trimmed.length > 0;

  async function chooseAvatar(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError("");
    if (!file.type.startsWith("image/")) {
      setError("请选择图片文件（PNG、JPG、GIF 或 WebP）。");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError("图片过大，请选择 10MB 以内的图片。");
      return;
    }
    try {
      const next = await cropAvatar(file);
      setDraftAvatar(next);
      setSaved(false);
    } catch {
      setError("头像读取失败，请换一张图片重试。");
    }
  }

  function save() {
    if (!canSave) return;
    setError("");
    onSave({ nickname: trimmed, avatar: draftAvatar });
    setSaved(true);
  }

  return (
    <div className="profile-settings">
      <div className="profile-tabs" role="tablist" aria-label="个人主页">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "info"}
          className={"profile-tab" + (tab === "info" ? " on" : "")}
          onClick={() => setTab("info")}
        >
          个人信息
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "portrait"}
          className={"profile-tab" + (tab === "portrait" ? " on" : "")}
          onClick={() => setTab("portrait")}
        >
          我的画像
        </button>
      </div>

      {tab === "info" ? (
        <div className="profile-panel" role="tabpanel" aria-label="个人信息">
          <div className="profile-avatar-setting">
            <button
              type="button"
              className="profile-avatar"
              aria-label="更换头像"
              title="更换头像"
              onClick={() => fileRef.current?.click()}
            >
              {draftAvatar ? (
                <img className="profile-avatar-img" src={draftAvatar} alt="" draggable={false} />
              ) : (
                <MaskIcon icon="account/avatar" className="profile-avatar-icon" />
              )}
              <span className="profile-avatar-edit" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"
                  strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </span>
            </button>
            <input
              ref={fileRef}
              type="file"
              className="profile-avatar-input"
              accept="image/png,image/jpeg,image/webp,image/gif"
              aria-label="选择头像图片"
              hidden
              onChange={(event) => void chooseAvatar(event)}
            />
          </div>
          <label className="profile-field">
            <span className="profile-field-label">昵称</span>
            <input
              type="text"
              className="profile-nickname-input"
              aria-label="昵称"
              value={draftName}
              maxLength={30}
              placeholder="请输入昵称"
              autoComplete="nickname"
              onChange={(event) => {
                setDraftName(event.target.value);
                setSaved(false);
              }}
            />
          </label>
          {error && <p className="profile-error" role="alert">{error}</p>}
          <div className="profile-actions">
            <button type="button" className="profile-save" disabled={!canSave} onClick={save}>
              保存
            </button>
            {saved && !dirty && <span className="profile-saved" role="status">已保存</span>}
          </div>
        </div>
      ) : (
        <div className="profile-panel profile-portrait" role="tabpanel" aria-label="我的画像">
          <span className="profile-portrait-icon" aria-hidden="true">
            <MaskIcon icon="account/avatar" />
          </span>
          <h3>画像尚未生成</h3>
          <p>完成任务并积累使用偏好后，系统会在这里逐步生成你的个人画像。</p>
        </div>
      )}
    </div>
  );
}
