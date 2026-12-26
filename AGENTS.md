# AGENTS.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 규칙

- 배포 시, 기존의 깃히스토리 모양과 일치하도록 배포할 것.
- ux 및 ui 디자인은 기존의 것과 통일감을 유지할 것.
- 불필요한 면책성 문구와 과도한 가이드 문구는 작성하지 말 것.
- 구현 시에 방어 문구, 면책 문구 등 사용자가 요구하지 않은 문구는 구현하지 않는다. 기본 전제조건은 사용자는 이 프로그램에 대해서 작동 및 사용법에 대해서 알고 있으며, 방어 문구 및 면책 문구는 사용자에게 방해가 된다는 것이다.
- 방어문구, 면책문구, 가이드 문구 등을 임의로 작성하지 말 것.

여기서 "기존"의 기준은 원본 업스트림(`glowingjade/obsidian-smart-composer`, 작성자 Heesu Suh · Kevin On 외 기여자)의 커밋이다. 업스트림의 마지막 커밋은 `6b38ab3`이며, 그 이후의 포크 커밋은 기준으로 삼지 않는다. 기준을 확인할 때는 `git log 6b38ab3`, `git show 6b38ab3:<path>`를 사용한다.

## 명령어

Node 버전은 `.nvmrc`(20.13)를 따른다.

```
npm run dev          # esbuild watch 빌드 (main.js, inline sourcemap)
npm run build        # tsc 타입 검사 후 production 번들
npm run build:bundle # esbuild production 번들 (타입 검사 생략, CI용)
npm run type:check
npm run lint:check   # prettier --check + eslint (--max-warnings=0, node_modules/.cache 캐시 사용)
npm run lint:fix
npm test             # jest
npx jest src/utils/chat/parse-tag-content.test.ts   # 단일 파일
npx jest -t '<테스트 이름>'                           # 단일 테스트
npm run migrate:compile   # drizzle/ 마이그레이션을 src/database/migrations.json으로 컴파일
```

`npm install` 실행 시 `prepare` 스크립트가 Husky Git 훅을 자동으로 활성화한다(CI 환경이나 Git이 없는 환경에서는 건너뜀).

- `.husky/pre-commit`: 스테이징된 파일에 `lint-staged`(Prettier 검사 + ESLint)를 실행한다.
- `.husky/pre-push`: `npm run type:check`를 실행한다.

CI(`.github/workflows/ci.yml`)는 PR과 `main` 푸시에서 `node_modules/.cache` 린트 캐시를 복원한 뒤 type:check → lint:check → test → build:bundle을 실행한다.

수동 확인은 저장소를 vault의 `.obsidian/plugins/` 아래에 두고 `npm run dev` 실행 후 Obsidian을 리로드한다.

## 깃 히스토리와 배포 (업스트림 방식)

- `main`은 선형 히스토리다. 머지 커밋 없이 PR을 squash merge하며, 제목 끝에 `(#PR번호)`가 붙는다.
- 커밋 제목은 영어, `type: 소문자로 시작하는 명령형 요약` 형식이다. type은 `feat`, `fix`, `chore`, `refactor`, `style`, `docs`. 예: `fix: support custom base URL for Gemini provider (#520)`
- 배포는 태그 푸시로만 한다. 태그는 `v` 없는 버전 숫자다(`.npmrc`의 `tag-version-prefix=""`): `git tag 1.2.9 && git push origin 1.2.9`
- 태그가 푸시되면 `release.yml`이 빌드하고, `main.js` · `manifest.json` · `styles.css`로 GitHub 릴리스를 만들고, `Version bump: <버전>` PR을 연다. 이 PR을 squash merge하면 `version bump: 1.2.9 (#523)` 커밋(작성자 github-actions[bot])이 남는다.
- 따라서 히스토리는 `기능/수정 커밋들 → version bump 커밋` 순서가 반복된다. `manifest.json`, `package.json`, `versions.json`의 버전은 `version-bump.mjs`가 올리므로 손으로 고치지 않는다.

## UI 규칙 (업스트림 방식)

- 스타일은 루트의 `styles.css` 한 파일에 둔다. 클래스명은 `smtcmp-` 접두사를 쓰고, 색상 · 간격 · 폰트는 Obsidian CSS 변수(`var(--...)`)를 사용한다.
- 설정 화면은 Obsidian 네이티브 컴포넌트를 감싼 `src/components/common/Obsidian*.tsx`(`ObsidianSetting`, `ObsidianButton`, `ObsidianDropdown`, `ObsidianTextInput`, `ObsidianToggle`, `ObsidianTextArea`)로 구성한다. 섹션은 `src/components/settings/sections/`에 하나씩 두고 `SettingsTabRoot.tsx`에서 조립한다.
- 모달은 `ReactModal`(`src/components/common/ReactModal.tsx`)로 React 컴포넌트를 Obsidian `Modal`에 띄운다.
- 아이콘은 `lucide-react`, 아이콘 버튼은 Obsidian의 `.clickable-icon` 클래스, 팝오버 · 드롭다운 · 툴팁 · 다이얼로그는 Radix를 쓴다.

## 코드 스타일

- 원본 업스트림의 파일 구성, 함수별 역할, 명명 방식과 처리 흐름을 이어간다. 새 기능도 업스트림에서 비슷한 역할을 하는 코드를 참고한다.
- 기능 변경, 버그 수정, 보안·성능 개선에 필요한 범위만 고친다. 줄 수를 줄이려고 읽기 어렵게 압축하거나 스타일을 통일하려고 코드를 전면 재작성하지 않는다.
- Prettier: 세미콜론 없음, 작은따옴표, trailing comma, 2칸 들여쓰기.
- ESLint: import는 그룹 사이 빈 줄 + 알파벳순(`import/order`), `interface` 대신 `type`, 미사용 변수는 `_` 접두사.

## 아키텍처

Obsidian 플러그인이다. esbuild가 `src/main.ts`를 CommonJS `main.js` 하나로 번들하고, `obsidian` · `electron` · CodeMirror · Node 내장 모듈은 external이다.

### 플러그인 진입점과 서비스 수명

`src/main.ts`의 `SmartComposerPlugin`이 `ChatView` · `ApplyView`(React 루트를 담는 `ItemView`), 커맨드, 설정 탭을 등록한다. 무거운 서비스(`DatabaseManager`, `RAGEngine`, `McpManager`)는 `getDbManager()` · `getRAGEngine()` · `getMcpManager()`로 처음 필요할 때 생성하고, 진행 중인 초기화 Promise를 공유하며, `onunload()`에서 정리한다. 새 서비스도 이 패턴을 따른다.

설정 변경은 `plugin.setSettings()` 하나로만 한다. zod 검증 → `saveData` → `settingsChangeListeners` 통지 순서로 진행되며, React 쪽은 `SettingsProvider`가 이 리스너를 구독한다.

### React 구조

`src/ChatView.tsx`가 `Chat` 컴포넌트를 `src/contexts/`의 Provider 스택(chat view, plugin, app, settings, dark mode, database, RAG, react-query)으로 감싼다. 채팅 쪽 컴포넌트는 `useSettings()`, `useApp()` 등의 훅으로 접근하고, 도구는 `useTools()`(= `plugin.toolManager`, `src/contexts/tools-context.tsx`)로 쓴다. 설정 탭(`src/settings/SettingTab.tsx`)은 `SettingsTabRoot`를 `SettingsProvider`로 감싸고, 각 섹션은 `useSettings()`로 설정을 읽으며 prop으로는 `app` · `plugin`만 받는다.

채팅 입력은 Lexical 에디터이며 `src/components/chat-view/chat-input/plugins/`의 플러그인으로 `@` 멘션, `/` 템플릿, 이미지 붙여넣기를 처리한다. 멘션 대상(파일, 폴더, vault, 현재 파일, 블록, URL, 이미지)의 타입은 `src/types/mentionable.ts`에 있다.

### 채팅 요청 흐름

`Chat.tsx` → `useChatStreamManager` → `ResponseGenerator`(`src/utils/chat/responseGenerator.ts`)

1. `PromptGenerator`(`src/utils/chat/promptGenerator.ts`)가 `ChatMessage[]`를 provider 중립적인 `RequestMessage[]`로 컴파일한다. 멘션된 파일 내용, URL/YouTube 본문, RAG 검색 결과를 여기서 프롬프트에 넣는다.
   - 프롬프트 캐시가 깨지지 않도록 앞부분을 고정한다. 시스템 프롬프트는 하나로 고정이고, 현재 파일은 전송 시점에 `ChatUserMessage.currentFile`로 한 번 캡처해 마지막 캡처 메시지에만 넣는다. 이미 보낸 메시지의 내용을 바꾸는 변경은 캐시를 무효화하므로 피한다.
   - provider 쪽 압축이 없는 모델은 `getClientHistoryLimit()`(`src/core/llm/modelCompatibility.ts`) 기준으로 오래된 메시지부터 잘라내고, 시작 지점을 `ChatAssistantMessage.requestStartId`에 남긴다.
   - 요청 크기는 직전 응답의 `prompt_tokens`와 그 요청의 글자 수(`ChatAssistantMessage.requestChars`)의 비율로 추정한다.
   - provider 압축이 일어난 뒤에는 어댑터가 압축 지점 앞의 메시지를 보내지 않는다. 그래서 사용자 지정 지침과, 압축 전에 캡처된 현재 파일은 압축된 턴 바로 뒤에 넣는다(`buildRequest`).
2. provider의 `streamResponse()`로 스트리밍하며 구독자에게 메시지 배열을 계속 통지한다.
3. 응답에 tool call이 있으면 `ToolManager`(`src/core/tools/toolManager.ts`, MCP와 CLI 도구를 묶음)로 실행한다(허용되지 않은 도구는 `PendingApproval` 상태로 멈춤). 모든 tool call이 끝나면 `chatOptions.maxAutoIterations`까지 반복한다. 반복 한도는 이 값 하나다.

### LLM 계층 (`src/core/llm/`)

- 모든 provider는 `BaseLLMProvider`(`generateResponse` / `streamResponse` / `getEmbedding`)를 구현하고, `manager.ts`의 `getProviderClient()`가 `provider.type`으로 분기해 생성한다. 전사 전용인 `microsoft-ai`만 예외로, `getProviderClient()`가 오류를 던진다.
- 요청 · 응답 타입(`src/types/llm/`)은 OpenAI 형태의 공통 포맷이다. `*MessageAdapter.ts`가 공통 포맷과 각 provider SDK 포맷을 변환하며, OpenAI 호환 provider들은 `OpenAIMessageAdapter`를 재사용한다.
- 구독 플랜(OAuth) provider는 `openai-plan`(Sign in with ChatGPT) 하나다. `codexAuth.ts`가 OAuth를, `openaiCodexProvider.ts`가 토큰 갱신을 담당한다. 갱신된 토큰은 `onProviderUpdate` 콜백으로 설정에 저장된다.
- 추론 설정은 provider마다 최신 모델 시리즈의 것 하나로 통일한다(`modelCompatibility.ts`의 `REASONING_EFFORTS`, `XAI_REASONING_EFFORTS`, `DEEPSEEK_REASONING_EFFORTS`, `GEMINI_THINKING_LEVELS`). 설정 화면과 요청 빌더가 같은 목록을 본다.
- 과거 모델은 지원하지 않는다. 같은 provider의 모델은 모두 같은 경로와 같은 설정으로 다루고, 모델 이름으로 동작을 가르지 않는다. 모델마다 값이 다를 수밖에 없는 것(최대 출력, 컨텍스트 크기, 가격)만 표에 두되 기본 제공 모델만 넣고, 그 외 모델은 provider의 모델 API나 기본값을 쓴다.
- 출력 길이·압축 시점 같은 한도 값은 provider가 기본값을 제공하면 값을 보내지 않고 기본값을 따른다. 기본값이 없으면 최대값을 쓴다(예: Claude의 `max_tokens`, xAI의 압축 시점, 잘라내기 기준은 컨텍스트 한도 전체). 출력과 컨텍스트가 충돌하면 컨텍스트를 최대화한다.
- 긴 대화는 provider가 제공하는 압축을 쓴다: Anthropic `context_management`(compaction), OpenAI Responses `context_management`, xAI `/responses/compact`, OpenRouter `context-compression` 플러그인. 압축 결과는 assistant 메시지의 `providerMetadata`에 저장해 다음 요청에 다시 보낸다. 그 외 provider는 위의 잘라내기를 쓴다.
- 프롬프트 캐시를 쓰는 것을 기본으로 한다. OpenAI의 시스템 프롬프트는 캐시되지 않는 `instructions` 대신 `input` 맨 앞의 developer 메시지로 보내고, 대화 id(`prompt_cache_key`)는 이 값으로 캐시 서버를 정하는 provider(xAI, Mistral, Perplexity, OpenRouter의 `session_id`)에만 보낸다.
- usage의 `prompt_tokens`는 캐시된 토큰을 포함한 전체 입력이고, `cache_read_tokens` · `cache_write_tokens`는 그 부분집합이다.
- provider를 추가할 때는 `src/types/provider.types.ts`, `src/constants.ts`, `src/types/chat-model.types.ts`, `src/types/embedding-model.types.ts`, `src/core/llm/manager.ts`를 함께 고친다.

### 설정 스키마와 마이그레이션

설정은 `src/settings/schema/setting.types.ts`의 zod 스키마로 정의된다. `parseSmartComposerSettings()`는 파싱에 실패하면 **기본값으로 초기화**하므로, 스키마 형태나 기본 provider/model 목록을 바꿀 때는 반드시 마이그레이션을 추가한다.

- `src/settings/schema/migrations/N_to_M.ts`와 `N_to_M.test.ts`를 추가하고, `migrations/index.ts`의 `SETTINGS_SCHEMA_VERSION`과 `SETTING_MIGRATIONS`에 등록한다.
- 기본 목록에 더하는 항목은 마이그레이션 파일 안에 리터럴로 고정한다. 같은 id의 사용자 항목은 type(모델은 providerType · providerId · model)까지 같을 때만 같은 항목으로 보고, 다르면 사용자 항목을 그대로 둔 채 새 항목 id에 `-2` 같은 접미사를 붙인다(`17_to_18.ts`, `27_to_28.ts`). `migrationUtils.ts`의 병합 함수는 id만 비교해 사용자 항목을 지우거나 덮어쓰므로 쓰지 않는다.

### 저장소

- 채팅과 템플릿은 vault의 `.smtcmp_json_db/` 아래 JSON 파일이다. `src/database/json/`의 `AbstractJsonRepository`를 상속하며, 목록 조회용 메타데이터를 파일명에 인코딩한다.
- 임베딩은 `src/database/modules/vector/VectorStore.ts`가 vault의 `.smtcmp_vector_store/` 아래 모델별 shard 파일로 저장한다.
- PGlite + Drizzle DB(`src/database/DatabaseManager.ts`)는 이전 버전의 `.smtcmp_vector_db.tar.gz`에서 임베딩과 템플릿을 한 번 옮길 때만 읽으며, 다시 저장하지 않는다. 스키마(`src/database/schema.ts`)를 바꾸면 `npx drizzle-kit generate --name <이름>` 후 `npm run migrate:compile`을 실행해야 반영된다. 변경 하나당 마이그레이션 파일 하나로 유지한다.
- PGlite는 ESM 전용이고 Node 환경을 감지하면 `node:fs`를 쓰려 하므로, `esbuild.config.mjs`의 `pgliteShimPlugin`과 `import-meta-url-shim.js`로 우회한다. 배경은 `DEVELOPMENT.md` 참고.

### Apply

assistant 응답의 편집 제안은 `<smtcmp_block>` 태그로 오며 `src/utils/chat/parse-tag-content.ts`(parse5)가 파싱한다. Apply는 `src/utils/chat/apply.ts`가 apply 모델에 파일 전체를 다시 쓰게 한 뒤, `ApplyView`에서 diff(`src/utils/chat/diff.ts`)로 보여 주고 사용자가 수락/거절한다.

### MCP

`src/core/mcp/mcpManager.ts`. Node가 필요하므로 데스크톱에서만 동작한다(`Platform.isDesktop`). 도구 이름은 `서버명__도구명` 형식이고, 도구 실행 허용 여부는 대화 단위로 관리한다.

### 테스트

핵심 동작과 재발 시 피해가 큰 버그를 검증하는 테스트만 최소한으로 둔다. 구현 세부사항을 테스트로 고정하지 않는다.

jest + ts-jest(node 환경). `obsidian` 모듈은 `__mocks__/obsidian.ts`로 대체된다. 테스트는 대상 파일 옆에 `*.test.ts`로 둔다.
