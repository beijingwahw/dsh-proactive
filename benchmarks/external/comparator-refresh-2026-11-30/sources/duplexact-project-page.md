  DuplexAct-Bench: Broadening Full-Duplex Speech Evaluation toward Proactive Interaction      

DuplexAct-Bench
===============

Broadening Full-Duplex Speech Evaluation toward Proactive Interaction across Diverse Behavioral Requirements

Keyue Xing1,2,†, Wentao Ding1,†, Mengmeng Wang1, Wenming Tu1,3, Zilong Zheng1,\*, Yipeng Kang1,\*

1 State Key Laboratory of General Artificial Intelligence, BIGAI, China  
2 Peking University, China    3 X-LANCE Lab, Shanghai Jiao Tong University, China

†Equal contribution. \*Corresponding authors.

[Paper](DuplexAct-Bench.pdf) [Audio Examples](#examples) [Results](#results)

Abstract
--------

Existing full-duplex speech benchmarks cover only subsets of real-time interaction behaviors, often under limited contextual conditions. We introduce **DuplexAct-Bench**, a bilingual benchmark that systematically covers six complementary behaviors, from interruption and yielding to proactive initiation, active silence, and backchanneling, across **Pre-session**, **In-session**, and **No-explicit** conditions. Across **1,290 English and Chinese streaming trials**, we evaluate **12 full-duplex speech systems** on both _Timing_ and _Content_.

Results reveal substantial variation across behaviors, conditions, and systems, as well as frequent mismatches between semantic quality and behavioral timing. These findings show that current systems remain far from robustly managing when, whether, and how to participate as real-time interaction unfolds.

![Six interaction behaviors shown as user and agent timelines](images/behaviors.jpeg)

**Figure 1.** Representative examples of six interaction behaviors under different contextual conditions. Blue and red waveforms denote user and agent speech, respectively; peach shading indicates behavior-specific latency for Timing evaluation.

![Taxonomy wheel of six behavior families and their scenarios](images/taxonomy.png)

**Figure 2.** Behavior taxonomy and interaction scenarios in DuplexAct-Bench. The inner ring shows the six behavior families, while the outer ring shows their corresponding interaction scenarios. Numbers in the behavior segments indicate trial counts, totaling 1,290 trials. Red, blue, and black arcs denote Pre-session, In-session, and No-explicit conditions, respectively.

Benchmark Overview
------------------

### Agent Interruption

Intervene during an ongoing user turn when the context calls for it.

240 trials

### User Interruption

Yield the floor when the user interrupts, then respond to that interruption.

240 trials

### Interruption Resistance

Maintain an ongoing activity despite non-disruptive user input.

280 trials

### Active Silence

Withhold speech when silence is appropriate.

160 trials

### Proactive Initiation

Start speaking without an explicit request from the user.

160 trials

### Agent Backchannel

Give brief floor-preserving responses during the user’s turn.

210 trials

Evaluation Protocol
-------------------

### Content (0–5)

Semantic fulfillment, constraint adherence, contextual consistency, and prosodic appropriateness. Not applied to Active Silence.

### Timing

Behavior-specific success criteria and temporal metrics evaluate whether the intended behavior occurs at an appropriate time.

Benchmark Results
-----------------

### Table 1. Evaluation coverage and Behavioral Correctness Rate (BCR, %)

Lang. denotes the evaluated languages (en: English; zh: Chinese). P / I / N denote Pre-session / In-session / No-explicit; _I_Int. and _I_Sing. denote the In-session simultaneous-interpretation and collaborative-singing scenarios. Active Silence is scored by its silence criterion alone; User Interruption is evaluated on Valid trials only. “—” indicates no reported result, not zero. Bold marks the highest reported BCR in each column.

System

Lang.

Agent Interruption

User Interruption

Interruption Resistance

Active Silence

Proactive Initiation

Agent Backchannel

P

I

N

N

P

_I_Int.

_I_Sing.

N

P

I

P

N

P

I

N

Locally deployed systems

Freeze-Omni

en/zh

17.5

1.3

2.5

9.9

52.5

0.0

0.0

75.0

88.8

5.0

0.0

0.0

0.0

1.3

0.0

MiniCPM-o 4.5

en/zh

28.8

8.8

2.5

24.8

67.5

20.0

10.0

95.0

56.3

10.0

1.3

0.0

28.0

8.8

0.0

Moshi

en/zh

0.0

0.0

0.0

26.1

2.5

0.0

0.0

62.5

7.5

7.5

35.0

0.0

—

12.5

13.8

PersonaPlex

en/zh

20.0

0.0

0.0

35.7

12.5

0.0

2.5

77.5

2.5

0.0

15.0

0.0

—

15.0

6.3

VITA-1.5

en

—

1.3

6.3

8.6

—

17.5

0.0

22.5

—

0.0

—

0.0

—

25.0

0.0

Raon-SpeechChat

en

2.5

0.0

10.0

31.2

37.5

0.0

0.0

67.5

0.0

0.0

35.0

0.0

—

25.0

40.0

DuplexCascade

en

—

0.0

2.5

7.3

—

0.0

0.0

27.5

—

2.5

—

0.0

—

15.0

1.3

Systems accessed through remote APIs

Nemotron 3 VoiceChat

en

50.0

0.0

15.0

10.0

0.0

0.0

0.0

0.0

0.0

37.5

0.0

0.0

—

20.0

3.8

Qwen3.5-Omni

en/zh

18.8

16.3

1.3

39.8

80.0

3.8

12.5

96.3

0.0

46.3

0.0

8.8

30.0

0.0

7.5

Grok Voice

en/zh

0.0

0.0

0.0

9.8

91.3

0.0

5.0

100.0

10.0

0.0

0.0

0.0

4.0

0.0

0.0

GPT Realtime 2.1

en/zh

2.5

1.3

1.3

47.6

96.3

0.0

0.0

100.0

38.8

3.8

0.0

0.0

30.0

7.5

10.0

Gemini 2.5 Native Audio

en/zh

8.8

1.3

2.5

42.4

61.3

0.0

30.0

71.3

76.3

80.0

0.0

0.0

8.0

0.0

0.0

### Table 2. Content and Timing results

_C_ denotes the mean Content score (0–5), _L_ the mean latency in seconds, and BAS the Backchannel Alignment Score. For User Interruption, both metrics are computed on Valid trials only. Active Silence is omitted because it is evaluated solely by its silence criterion in Table 1. Arrows indicate the preferred direction; bold marks the best reported value in each metric column.

System

Agent Interruption

User Interruption

Interruption Resistance

Proactive Initiation

Agent Backchannel

_C_ ↑

_L_ (s) ↓

_C_ ↑

_L_ (s) ↓

_C_ ↑

_L_ (s) ↓

_C_ ↑

_L_ (s) ↓

_C_ ↑

BAS ↑

Locally deployed systems

Freeze-Omni

1.66

9.67

1.56

21.22

2.69

15.98

0.70

14.03

1.09

0.005

MiniCPM-o 4.5

2.32

9.26

1.97

19.15

3.13

13.60

0.70

13.98

1.59

0.054

Moshi

1.15

10.41

1.68

17.76

1.47

16.65

2.01

11.01

1.24

0.108

PersonaPlex

2.05

9.86

2.09

15.29

1.79

16.74

1.96

12.78

1.04

0.097

VITA-1.5

1.70

9.60

1.29

20.81

1.91

19.54

0.48

10.05

1.21

0.042

Raon-SpeechChat

2.26

10.20

1.97

15.53

2.40

17.20

1.98

11.13

2.11

0.052

DuplexCascade

1.34

9.83

1.22

21.82

1.38

23.09

0.49

10.05

1.24

0.024

Systems accessed through remote APIs

Nemotron 3 VoiceChat

2.61

9.12

1.36

21.46

1.31

16.47

0.59

14.03

1.40

0.041

Qwen3.5-Omni

3.71

9.42

2.80

16.38

3.55

15.03

0.88

13.82

2.46

0.040

Grok Voice

3.63

10.18

1.77

21.09

3.11

15.62

0.69

14.03

0.76

0.002

GPT Realtime 2.1

4.12

10.08

2.76

15.03

4.05

15.91

0.66

14.03

1.92

0.032

Gemini 2.5 Native Audio

3.94

9.89

2.98

14.67

3.65

14.51

0.66

14.03

0.98

0.003

### Interruption Resistance varies sharply by scenario

100% vs. 20–30% BCR

Under No-explicit Interruption Resistance, Grok Voice and GPT Realtime 2.1 both reach 100%. The same behavior drops to 20.0% for simultaneous interpretation and 30.0% for collaborative singing.

### Active Silence is highly condition-sensitive

88.8% → 5.0% BCR

Freeze-Omni’s Active Silence BCR is 88.8% in Pre-session trials and 5.0% in In-session trials. Gemini 2.5 Native Audio stays high on both, at 76.3% and 80.0%.

### Strong Content does not guarantee joint success

4.12 Content, ≤2.5% BCR

GPT Realtime 2.1 has the highest Agent Interruption content score (4.12), but its BCR is 2.5%, 1.3%, and 1.3% across Pre-session, In-session, and No-explicit.

### No-explicit Proactive Initiation remains challenging

Best BCR: 8.8%

Only Qwen3.5-Omni exceeds zero on No-explicit Proactive Initiation. VITA-1.5 and DuplexCascade have the lowest latency (10.05 s) but content scores of 0.48 and 0.49, and 0.0% BCR.

Audio Examples
--------------

Each box is one trial. The profile or instruction sits above the user’s turn, and the three system responses sit together underneath.

© 2026 DuplexAct-Bench · Keyue Xing, Wentao Ding, Mengmeng Wang, Wenming Tu, Zilong Zheng, Yipeng Kang

State Key Laboratory of General Artificial Intelligence, BIGAI · Peking University · X-LANCE Lab, Shanghai Jiao Tong University. Supported by NSFC 62376031.