# 한국어 웹진 품질관리

이 디렉터리는 company-networking/index.html의 한국어 원고를 반복 검수하기 위한 기준과 실행 경로를 담습니다.

## 순차 실행

1. 바른한글/Nara Speller로 원고 전체를 수동 점검합니다. 검사기의 제안은 브랜드명과 업계 용어를 확인한 뒤 적용합니다.
2. py-hanspell을 선택형 반복 검사로 실행합니다. 네이버 검사기 기반이라 외부 요청과 일시적인 실패가 있을 수 있으므로 결과는 advisory 리포트로 보관합니다.
3. GeulLint와 hanlint를 CI의 장기 품질관리 경로로 사용합니다. GeulLint는 로컬 맞춤법·문법·문체 검사, hanlint는 번역투·명사 나열·이중 피동 등 문장 품질 검사를 담당합니다.

## 로컬 실행

결정론적 검사:

    python quality/check_html.py --output-text /tmp/company-networking.md

py-hanspell 반복 검사:

    python -m pip install py-hanspell
    python quality/check_html.py --hanspell --report quality/spelling-report.md --output-text /tmp/company-networking.md

hanlint:

    python -m pip install hanlint
    hanlint /tmp/company-networking.md --format json

GeulLint v0.4.0-beta.1:

    geullint check /tmp/company-networking.md --format json

## 프로젝트 표기 사전

다음 표기는 검사기 오탐으로 삭제하거나 일반어로 바꾸지 않습니다.

- VARIS
- 에듀인애드
- 3D FX
- 모션그래픽
- 포트폴리오
- 기업 네트워킹

## CI 원칙

- 결정론적 프로젝트 규칙은 실패 기준으로 실행합니다.
- py-hanspell, GeulLint, hanlint는 외부 서비스·베타 엔진의 특성을 고려해 advisory 리포트로 실행합니다.
- 자동 교정 결과를 그대로 게시하지 않고, 문맥과 고유명사를 사람이 확인합니다.
- 개인 식별 정보가 포함된 원고는 외부 검사 서비스에 보내지 않습니다.
