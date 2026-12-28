# Boundless 内部协议契约（开发用，不进公开仓库也可保留）

零运行时依赖：服务端只用 Node 内置模块（http/net/dgram/crypto/fs）。WebSocket 用手写 RFC6455 实现（src/ws.js），渲染层用浏览器原生 WebSocket，测试用 src/ws-client.js。

## 端口
- HTTP+WS 同端口，默认 52777，被占用自动 +1 试 20 个。
- UDP 发现端口 52778：客户端广播 `{"t":"boundless-discover","v":1}`，主机单播回 `{"t":"boundless-host","spaceName","hostName","port","online","version"}`。主机也周期广播 announce。

## 数据目录（主机，软件外独立文件夹）
```
<dataDir>/
  space.json        {id,name,createdBy,createdAt,version}
  members.json      [{id,name,color,avatarFileId,createdAt,lastSeen,isSpaceAdmin}]
  projects.json     [{id,name,archived,createdBy,createdAt}]
  canvases/<canvasId>.json {id,projectId,name,archived,admins:[memberId],createdBy,createdAt,cards:[],frames:[],bookmarks:[]}
  files/<fileId><ext>        原文件
  files-meta.json   {fileId:{name,ext,size,hash,mime,kind,uploadedBy,uploadedAt,width,height,duration,previewable,thumbOf}}
  thumbs/<fileId>.jpg        缩略图（客户端生成上传或服务端占位）
  trash.json        [{id,canvasId,card,deletedBy,deletedAt}]
  oplog.jsonl       操作记录
  assets.json       [{id,fileId,name,uploadedBy,uploadedAt,tags}]
```
写入用临时文件+rename 原子替换。备份=整目录复制到第二位置（定时+手动）。

## 卡片 card
{id,kind:'image'|'video'|'audio'|'text'|'note',fileId?,text?,x,y,w,h,z,locked,groupId?,createdBy,createdAt,updatedBy,updatedAt}
frame {id,title,x,y,w,h,color,titleColor,titleScale,locked,createdBy}

## HTTP API（JSON，错误 {error:"中文人话"}）
- GET /api/info -> {spaceName,hostName,version,online,diskFree,diskTotal,storageUsed}
- POST /api/join {name,color} -> {member}（重名自动加后缀并返回实际名字；已有 memberId 则 POST /api/hello {memberId} 更新 lastSeen）
- POST /api/member/update {memberId,name?,color?,avatarFileId?}
- GET /api/members -> [{...member,online}]
- POST /api/member/admin {actorId,memberId,action:'rename'|'delete'|'merge'|'resetAvatar'|'setSpaceAdmin',value?}（仅空间管理员）
- GET /api/projects / POST /api/projects {name,memberId} / POST /api/project/update {id,name?,archived?}
- GET /api/canvases -> [{id,projectId,name,archived,admins,createdBy,cardCount,onlineCount}]
- POST /api/canvases {projectId,name,memberId} -> canvas（含示例画布逻辑在服务端建空间时）
- GET /api/canvas/:id -> 完整 canvas
- POST /api/canvas/update {id,actorId,name?,archived?,admins?}（画布/空间管理员）
- POST /api/canvas/duplicate {id,actorId} / POST /api/canvas/delete {id,actorId}（进回收站保留）
- GET /api/file-exists?hash= -> {exists,fileId?}
- PUT /api/upload?name=&memberId=&hash= （body 原始字节；服务端算 hash 校验+去重；磁盘预检；返回 file meta；同名不覆盖靠 fileId 区分）
- GET /files/:fileId （Range 支持，视频流）/ GET /files/:fileId?download=1 （Content-Disposition 原文件名）
- PUT /api/thumb/:fileId （jpeg 字节）
- GET /api/assets?q= / POST /api/assets {fileId,name,memberId} / POST /api/assets/delete
- GET /api/search?q= -> {canvases:[],cards:[{canvasId,canvasName,card}],assets:[],members:[]}（含拼音首字母，服务端用 src/pinyin.js）
- GET /api/trash / POST /api/trash/restore {id,actorId} / POST /api/trash/purge
- GET /api/oplog?limit=
- GET /api/export/canvas/:id.zip （store-only zip，含原文件+canvas.json）
- POST /api/backup {actorId}（空间管理员，复制到 space.json 里 backupDir）
- POST /api/space/update {actorId,name?,backupDir?,trashDays?}

## WebSocket 消息（JSON 文本帧）
客户端->服务端：
- {t:'hello',memberId,canvasId?} 加入空间，可选直接进画布房间
- {t:'enter',canvasId} / {t:'leave'} 切换房间（只收当前画布同步）
- {t:'op',canvasId,op:{kind:'card.add'|'card.update'|'card.delete'|'frame.add'|'frame.update'|'frame.delete'|'bookmark.add'|'bookmark.delete',card?/frame?/id?,patch?},opId}
- {t:'select',canvasId,cardIds:[]} 在场选中（颜色+名字+头像由成员表推导）
- {t:'watch.invite',canvasId,cardId} / {t:'watch.join',roomId} / {t:'watch.leave'} / {t:'watch.state',roomId,playing,time,rate}（仅房主）
- {t:'voice.state',canvasId,micOn,listenOn,speaking} 语音厅状态（默认闭麦）
- {t:'voice.signal',canvasId,to,signal} WebRTC 信令（SDP/ICE），服务端只转发给同房间目标成员，限 64KB；音频点对点不经主机，无 STUN/TURN
- 文档卡 card.kind='doc'，含 docType(txt/docx/xlsx) 与 docMode(fit/page，随卡同步)
服务端->客户端：
- {t:'welcome',member,members,projects,canvases}
- {t:'members',members:[{...online}]} 成员变化
- {t:'canvases',canvases:[...]} 画布列表变化（不含卡片内容）
- {t:'canvas',canvas} 进入房间时全量
- {t:'op',canvasId,op,actorId,opId} 只发同房间其他人
- {t:'select',canvasId,memberId,cardIds} 只发同房间
- {t:'watch.invited',roomId,canvasId,cardId,fromMemberId,fileId}
- {t:'watch.room',room:{id,cardId,fileId,hostId,members:[memberId],playing,time,rate,updatedAt}}
- {t:'voice.roster',canvasId,members:[{memberId,micOn,listenOn,speaking}]} 只发同房间
- {t:'voice.signal',canvasId,from,signal} 转发的 WebRTC 信令
- {t:'notice',text} 托盘红点类提示（如新上传）
服务端权威：op 落盘后广播；card 同一时间一人拖由 select 状态在客户端提示，服务端 last-write-wins 并记录 oplog。

## 身份清理
服务端每小时检查：lastSeen 超 30 天且非空间/画布管理员 -> 删除 member 记录（文件保留，uploadedBy 名字快照存在 meta 里 uploaderName）。

## 版本
APP_VERSION 常量在 src/version.js；join 时客户端带 version，主版本不同返回 {error:'版本太旧，请更新'}。
