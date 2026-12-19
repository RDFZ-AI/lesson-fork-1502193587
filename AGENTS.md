<!-- RDFZ lesson integration -->
# 本仓库的实际接入方式

本次输入为 standalone；仓库原有运行入口已经依赖宿主身份、数据作用域和平台模型，没有可恢复的独立账号服务入口。本候选保留该既有服务模式，因此 recipe 声明 bridge=true、schoolData=true、useRuntime=true，不新增账号体系、教师界面或结果页面。个人错题、附件和模型业务仍须使用平台确认的学生身份。

## 构建、入口与冷启动

教学入口 apps/web/index.html 引用未编译的 src/main.tsx，仓库没有已提交的可直接浏览静态成品。根 package.json 的 build 顺序为清理发布依赖、构建 web、构建 server，再运行 scripts/build-release.mjs 组装发布包。没有修改依赖声明、锁文件或构建脚本，也没有通过构建补丁改写业务源码。

前端产物是 apps/web/dist。Vite 从 NEXT_PUBLIC_BASE_PATH 读取平台挂载基址。服务入口是 build/server/dist/index.js；其所在目录包含编译模块、ESM package.json、生产 node_modules、题库 assets/bank/questions.json 和官方 rdfz-runtime/server.cjs。平台将这些内容分别复制到 public 和 server，服务不能依赖源码目录。公开样本由发布脚本复制到前端 samples 目录。

健康检查为 GET /api/health，在登录、存储初始化和模型调用之前返回，不创建业务目录、不获取业务写锁。官方 SDK 的令牌校验仍然有效。SDK 原件由平台提供，本候选不修改它。

## 教师入口与权限

普通课件页 /lesson/<id>（含预览）只提供学生或匿名视图，不会注入 context.teacher。教师查看全班结果与判分必须从平台的「查看作答/结果」入口 /lesson/<id>/results 打开；平台按班选定后挂载 /_teacher/<classId>/，共享模式为 /_teacher/_shared/。请求和导航必须保留该前缀。class 模式要求学校已建班并设置本课件使用班级。

当前仓库没有教师查看全班作答或判分界面，本候选不虚构这些功能。原题库维护代码不等于教师结果后台，现有宿主业务入口不会接受其 Bearer 管理令牌，也不以环境变量或学生身份授予教师权限。后续若开放教师维护功能，必须先使用当前请求的 context.teacher 鉴权，并将维护数据移到对应 dataScope；不得直接开放原全局题库写入接口。严禁添加学号或手机号白名单、学生端身份调试按钮。

## 学生登录、会话和数据边界

页面启动不自动打开登录框。apps/web/src/lib/identity.ts 的 requestPlatformLogin() 只供用户点击登录、切换身份或明确的受保护提交操作调用。示例：按钮点击处理函数内调用 requestPlatformLogin()；该函数在当前 frameElement 派发 rdfz:lesson-identity。登录页保留明确的「学生登录」按钮，关闭宿主弹窗后保持页面稳定。

初始身份和重新确认身份使用 apps/web/src/lib/api.ts 的 restoreSession()，读取课件自己的 api/auth/me；后端只依据当前请求的 context.student 返回会话。不能将消息携带的 student 直接作为业务授权。监听器在异步读取前安装，核验 event.source === window.parent 和 event.origin === location.origin，按身份字段值去重。首次快照同步会话，重复快照不重置页面；切换学生、班级、分组或退出时中止旧请求、清理旧状态并重新读取会话，保留 iframe，不刷新整个页面。读取会话或收到快照不得触发登录事件。

本机匿名草稿和服务端已登录记录隔离，不自动认领，也不宣称本地记录已同步。旧账号数据及原目录保留；没有可信映射时，平台身份从空记录开始，不能按姓名或邮箱自动迁移。学生所有者使用 kind、schoolId 和 studentId 的稳定组合。新增按身份提交业务必须由服务端检查 context.student；教师权限单独检查 context.teacher，客户端传入的用户 ID 不能代替授权。

API、附件和样本由实际文档 URL 推导课件挂载目录，兼容无尾斜杠挂载根、index.html 和教师前缀。现有导航使用 hash，保留文档挂载路径。平台入口不注册离线 Service Worker，避免缓存身份与服务响应。

## 存储与并发

身份确认后，每个业务请求从自己的 context.dataScope.dataRoot 获取目录。上传、附件下载、PDF 和个人记录仍沿原所有者校验；匿名请求不得进入个人数据路径。独立数据工具保留显式 DATA_DIR 行为，宿主请求不能回退到工具目录。

apps/server/src/store/db.ts 的 withRepository 为每个请求创建独立快照，不在模型等待期间共享可变 Repo。SDK withStoreWriteLock 只包裹初始本地快照读取以及最终短时间合并写入。业务处理、图片处理、PDF 渲染和模型调用均在写锁外运行。完成后重新读取最新记录，按表主键合并本次变化；无关记录的并发更新保留，同一记录已被其他请求修改时返回 STORAGE_CONFLICT，拒绝用旧快照覆盖。业务响应在合并落盘后才返回，现有任务与结果响应结构不变。请求取消或处理抛出异常时，不提交该请求尚未落盘的快照。

当前实现没有响应后继续借用模型权限的后台任务，也没有常驻业务锁。任务归属在创建时由当前用户确定，执行和写回沿用同一有效请求及作用域，读取结果仍按当前请求重新鉴权。

## 平台模型及能力范围

真实调用入口是 gateway/live.ts，经 apps/server/src/host.ts 的 platformCompletion(messages, maxTokens, timeoutMs) 使用当前有效请求的 runtimeServices.chatCompletion，读取结果 content。保留 OCR、手写识别、解题、复习判定与费曼提示词及解析。模型由平台选择，无需配置 API Key，不指定供应商模型名与 temperature。图像结构为 {type:'image',image:{data,mimeType}}。匿名请求无模型权限，不能借用已结束请求的 runtimeServices。

后续服务端业务也必须从当前 startLessonApplication 请求取得 runtimeServices，再调用 chatCompletion({messages,maxTokens,timeoutMs,signal}) 并读取 .content；流式业务使用当前请求的 chatCompletionStream。严禁在 withStoreWriteLock 写锁回调内执行模型调用、lookupStudent 或其他网络请求：先读快照，锁外完成模型或网络步骤，最后短时间加锁按最新记录合并写回。

平台契约没有语音转写能力，仓库已有接入代码停用了录音入口和供应商 ASR；/api/asr 返回能力不可用。文字作答、评分和追问继续保留，不新增直连回退或 Key 表单。

## 核对与验证状态

本轮只读核对了 HTML、React 启动、Vite 基址、根构建脚本、服务发布布局、会话及身份监听、业务鉴权、作用域目录、模型网关、任务和存储调用关系。修复了原先 index.ts 用 SDK 写锁包住整个业务请求、导致模型在写锁内执行的问题。服务端响应结构保持一致，前端调用协议不变。

按照本次只读分析约束，未安装依赖、执行仓库脚本、运行构建、启动服务或运行测试。冷启动、构建及健康检查结果以平台对完整候选的实际验证为准。
