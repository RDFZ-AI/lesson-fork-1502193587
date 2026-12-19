<!-- RDFZ lesson integration -->
# 本仓库的实际接入方式

本课件使用 class 服务模式，recipe.kind=service、bridge=true、schoolData=true、useRuntime=true。保留原错题批改、复习、费曼文字讲解、附件与 PDF 归档。平台学生身份是本部署唯一业务身份，不要求注册课件账号或输入课件密码；旧本地账号文件和旧个人目录保留，不按姓名、邮箱或自填学号自动认领。

## 构建与发布

教学入口 apps/web/index.html 引用 src/main.tsx，仓库没有可直接发布的已编译静态成品。沿用根 package.json 的 build：清理旧发布依赖、构建前端、编译服务端，再由 scripts/build-release.mjs 复制精确生产依赖、SDK、题库与样本。不修改依赖声明和锁文件，不通过构建脚本改写业务源码。

前端产物为 apps/web/dist，Vite 按 NEXT_PUBLIC_BASE_PATH 配置资源基址。服务入口为 build/server/dist/index.js，其整个目录包含编译模块、ESM package.json、生产依赖、rdfz-runtime/server.cjs 和 assets/bank/questions.json。平台分别将前端内容复制到 public、服务入口目录内容复制到 server。SDK 由平台提供，业务候选不复写 SDK。

健康检查为 GET /api/health，在登录、业务目录初始化和写锁之前返回；无需学生、教师或模型授权。顶层只装配应用，不初始化个人存储。

## 教师如何进入

普通课件页 /lesson/<id>（含预览）只提供学生或匿名视图，不会注入 context.teacher。教师查看全班结果与判分必须从平台的「查看作答/结果」入口 /lesson/<id>/results 打开，由平台按班选定后挂载 /_teacher/<classId>/，共享模式挂载 /_teacher/_shared/。请求和导航必须保留教师及班级挂载前缀。class 模式要求学校已建班并设置本课件使用班级。

当前仓库没有教师查看全班作答或判分界面，本次不创建教师后台或结果按钮。原题库维护工具使用独立管理令牌及全局目录，不属于学生教学流程；宿主业务入口拒绝该路径，不将旧管理令牌视为教师身份。未来若增加教师业务，必须在请求中单独校验 context.teacher，并把数据放入当前 dataScope.dataRoot；不得直接开放原全局维护写入。严禁添加学号、手机号白名单或学生端身份诊断、调试按钮。

## 学生登录与会话

apps/web/src/pages/LoginView.tsx 保留清晰的「学生登录」按钮。页面启动不自动弹登录框。登录只由用户点击登录、切换身份，或未来明确的受保护提交触发 apps/web/src/lib/identity.ts 的 requestPlatformLogin()：它在当前 frameElement 派发 rdfz:lesson-identity。关闭登录框不触发提交、刷新或再次弹窗。

调用示例：在用户点击处理函数中执行 requestPlatformLogin()。不要在页面启动、刷新、本地草稿保存、会话读取或收到身份快照时执行。

初始身份和重新确认身份调用 apps/web/src/lib/api.ts 的 restoreSession()，读取当前课件挂载根下 api/auth/me。后端只依据当前请求 context.student 映射用户，不接受旧本地令牌、请求体用户 ID 或学生自填账号作为身份。所有者稳定标识继续使用 kind、schoolId、studentId 组合，保留 guest 类型，不缓存某次请求的用户到共享服务。

身份监听在异步会话读取之前安装，核验 event.source === window.parent 和 event.origin === location.origin；首次快照同步会话，重复快照按字段值去重。学生、班级、分组变化或退出时中止旧请求、清理组件状态和任务缓存，并重读服务端会话。消息不能授予权限。不调用 location.reload()，保持 iframe 和 hash 路由。

本机匿名草稿与服务端已登录记录分开保存，不自动认领，也不宣称本机记录已经同步。现有教学流程要求先登录再上传和提交，取消登录不会写入个人记录。新增按身份提交业务仍必须由服务端验证当前 context.student 和所有权。

资源、API、样本和附件继续通过 lessonUrl() 按真实文档 URL 解析，兼容挂载根无尾斜杠、index.html 和教师前缀。平台入口不注册离线 Service Worker。

## 存储、附件与并发

业务路径在每次请求确认身份后读取 context.dataScope.dataRoot。上传、附件、PDF、记录列表和详情保留原所有者检查；匿名请求不能访问个人数据。旧独立账号模块不再被宿主入口、身份解析或认证路由导入。独立数据工具保留显式 DATA_DIR 行为，不作为平台请求回退。

apps/server/src/store/db.ts 的 withRepository 为每个业务请求创建独立快照，仅在读取本地快照及最终合并落盘时使用 SDK withStoreWriteLock。模型、网络、图片处理及 PDF 渲染在锁外完成。写回重新读取最新记录并按主键合并；无关记录的并发变化保留，同一记录冲突返回 STORAGE_CONFLICT，不用旧快照覆盖。响应在最终合并后返回。当前任务在创建请求结束前完成，不借用已结束请求的模型权限；任务所有者和作用域沿当前请求固定，读取时重新鉴权。

## 平台模型与能力范围

实际调用链为 gateway/live.ts → model-providers.ts 的 completeForRole() → host.ts 的 platformCompletion() → 当前请求 runtimeServices.chatCompletion({messages,maxTokens,timeoutMs,signal})，非流式读取 .content。原 OCR、手写识别、解题、评分和追问提示词及解析保留，图片使用 {type:'image',image:{data,mimeType}}。无需配置 API Key，不指定供应商模型名或 temperature，不提供供应商直连回退。匿名请求无模型权限。

后续服务端调用示例：在 startLessonApplication 的当前业务请求中，鉴权后执行 const result = await runtimeServices.chatCompletion({messages,maxTokens:4000,timeoutMs:120000,signal:request.signal})，读取 result.content。已有业务也可调用 host.ts 的 platformCompletion(messages,maxTokens,timeoutMs)。流式业务应使用当前请求的 runtimeServices.chatCompletionStream，不能缓存该服务给响应后的任务。

严禁在 withStoreWriteLock 写锁内执行 chatCompletion、chatCompletionStream、lookupStudent 或其他耗时网络调用。顺序必须是先读快照、锁外调模型或网络、最后短时间加锁按最新记录合并写回。

平台契约没有语音转写能力，本次停用 ASR 调用；api/meta 的 features.asr=false 使原受该能力控制的录音入口不可用，/api/asr 返回明确不可用提示。费曼文字作答及追问保留。没有增加语音供应商依赖或 Key 配置入口。设置页只探测一次共享平台通道，不把已停用的 ASR 当成模型连接失败。

## 核对与验证状态

本轮只读追踪了前端入口、登录页面、会话 API、身份监听、服务鉴权、目录选择、个人记录及附件所有者检查、模型网关、任务和并发写锁、构建与发布布局。沿用现有实际 build 脚本，不变更依赖或锁文件。

本轮未安装依赖、运行仓库脚本、执行构建、启动服务或运行测试；构建、冷启动和健康检查由平台验证完整候选。
