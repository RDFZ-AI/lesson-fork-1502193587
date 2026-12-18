<!-- RDFZ lesson integration -->
# 本仓库的宿主接入

本候选使用 shared 服务模式，启用宿主身份、学校数据作用域和模型桥接。教学入口是 apps/web/index.html 引用的 React/TSX；仓库没有已编译静态成品。保留原 App 启动顺序、事件绑定、hash 路由以及拍照、确认、批改、复习和费曼文字作答流程，不创建教师界面。

## 构建和发布布局

根 package.json 的 build 先用 scripts/clean-build.mjs 清掉上次发布依赖，再调用 web 与 server 的实际 build，最后由 scripts/build-release.mjs 组装发布包。没有改动依赖声明或锁文件。build-release 只复制已安装的生产依赖（不跑 install、不重新解析版本），每个包占独立槽位并以相对链接建同槽位依赖，保证 sharp 的原生库相邻可加载；Windows 使用 junction，无需额外权限。Vite 优先读取 NEXT_PUBLIC_BASE_PATH。前端产物为 apps/web/dist，并包含原公开 samples 资源。服务入口为 build/server/dist/index.js；该入口所在目录同时包含所有编译模块、package.json、独立生产 node_modules、随包题库 assets/bank/questions.json 和 rdfz-runtime/server.cjs。SDK 由平台提供，本仓只分发不修改其实现。host.ts 加载 SDK 时先找入口同目录，找不到再回退仓库根目录，因此源码态运行测试脚本与脚本工具也不需要先构建。

宿主将前端产物复制到 public，将入口所在目录复制到 server；index.js 的相对模块、生产依赖和 host.js 引入的 ./rdfz-runtime/server.cjs 均位于 server 内。公开样本从工作目录 public/samples 读取，不依赖源码树。健康检查 /api/health 在身份验证、业务存储和模型调用之前返回，不创建数据目录或获取业务锁。接入自检用 `pnpm run build && pnpm run verify:rdfz`：检查发布布局、在产物中加载 sharp 与 SDK、以临时 RDFZ_* 环境启动应用，并断言健康检查 200、缺少令牌 403、前缀外路径 404。

## 登录与会话

apps/web/src/lib/identity.ts 提供 requestPlatformLogin()，只供用户主动登录、切换或受保护操作调用，例如按钮处理函数中调用 requestPlatformLogin()。它在当前 frameElement 派发 rdfz:lesson-identity。加载、刷新、会话读取、取消登录及身份消息均不调用它。

通过 apps/web/src/lib/api.ts 的 restoreSession() 重新确认课件服务端会话；响应身份只来自当前请求的 context.student。宿主消息只触发同步，不能授予业务权限。监听器先于异步会话读取安装，核对消息来源和 origin，按完整身份字段值去重。首次快照或身份变化取消旧请求，销毁旧用户页面状态，重新读取服务端会话；重复快照不重置页面，也不刷新 iframe。取消登录后登录页保持稳定，可再次主动登录。

API、样本和附件通过实际文档 URL 计算课件目录。无尾斜杠挂载根会作为目录解析；index.html 则使用所在目录。教师挂载前缀会保留。原导航全部使用 hash，首页、台账、详情、费曼页和返回操作不改变文档路径，因此也保留该前缀。构建资源使用 Vite 的平台基址。

## 数据和授权

平台业务入口不再接受邮箱、JWT、URL 签名或客户端用户 ID 作为身份。正式学生和访客按 kind、schoolId、studentId 映射稳定所有者。旧账号、旧记录及原目录保留，不按姓名或邮箱自动认领；无可信映射的平台身份从空个人记录开始。

每次受保护请求先校验学生与 dataScope，再使用 context.dataScope.dataRoot。SDK 目录锁覆盖该次业务请求；存储实例按目录复用，进入请求时重新读取快照，避免跨进程旧缓存。实例不持有请求身份。所有记录写入在返回前原子保存，无响应后的模型任务、常驻数据锁或定时任务。进程退出清理实例；请求结束释放 SDK 锁。上传、下载和识别读取附件均在请求内取得当前数据目录。列表、详情、结果、确认、复习和费曼接口沿用所有者检查；图片下载每次也重新检查当前所有者，旧签名不能代替授权。

原独立数据工具的导出符号继续保留，只在显式提供 DATA_DIR 且没有宿主请求或宿主进程标记时使用工具目录。平台服务没有邮箱登录或独立账号回退。新增按身份提交或教师业务时必须在服务端验证 context.student 或 context.teacher；当前仓库没有教师界面，未新增教师功能。

## 模型与任务

apps/server/src/host.ts 的 platformCompletion(messages, maxTokens, timeoutMs) 从当前有效业务请求取得 runtimeServices，调用 chatCompletion 并读取 content；图片使用 {type:'image',image:{data,mimeType}}。模型由平台选择，不发送供应商模型名或 temperature。原 OCR、手写识别、解题、结构化复习核验以及费曼提示词和输出解析保留，供应商直连、Key 依赖及 mock 回退移除。元数据保留 is_mock 字段并固定为 false。

业务调用仍经 gateway.call；识别与批改的 startTask 改为等待模型、结果及任务状态保存完成后返回。前端提交期间显示等待状态，提交响应携带终态任务，原 pollTask 调用直接消费该终态，再读取鉴权结果接口。历史任务读取接口保留，但不会借用已结束请求继续模型调用。身份变化会中止请求并丢弃旧响应。

宿主契约没有语音转写能力，因此本候选移除录音入口、浏览器转写调用及供应商 ASR 实现，原 /api/asr 明确返回能力不可用。文字作答、评分和追问继续可用。平台入口不注册离线 Service Worker，避免缓存身份和服务响应。

## 核对范围

已按源码追踪真实 HTML、Vite、根构建脚本、服务编译布局、鉴权入口、所有业务路由、模型网关、附件读写、任务调用方及前端 hash 导航。已静态推演普通挂载根、index.html 和教师前缀下的 API、资源及往返导航。按照只读分析要求，没有安装依赖、执行仓库脚本、运行构建、启动服务或运行测试；上述行为是候选实现与源码核对结论，不代表已经运行验证。
