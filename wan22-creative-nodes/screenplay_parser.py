"""Import episodic screenplays and explicit Chinese shot lists without line splitting."""
import math
import re
from uuid import uuid4

NUM = r"[零〇一二三四五六七八九十百千万\d]+"
EPISODE = re.compile(rf"^第\s*({NUM})\s*集\s*(.*)$")
SCENE = re.compile(rf"^(?:第\s*{NUM}\s*[场幕]|场景\s*{NUM}|(?:INT|EXT)[.\s]|内景|外景|\d+[.、]\s*(?:内|外)|【场景】)", re.I)
SHOT = re.compile(r"^(?:镜(?:头)?\s*([\d]+(?:\s*[-—－]\s*[\d]+)?)|SHOT\s*([\d-]+))\s*(?:[｜|：:]|$)(.*)$", re.I)
FIELD = re.compile(r"^(画面(?:描述|提示词)?|视频提示词|提示词|台词|对白|字幕|音效|表演|景别|运镜|时长|场景|本镜角色|角色|人物)\s*[：:]\s*(.*)$")
SPOKEN = re.compile(r"^([^：:\n]{1,24})[：:]\s*(.+)$")
META = {"统一画风", "整体风格", "统一配色", "画幅", "负面词", "负面提示词", "台词规则", "角色名", "角色", "人物", "出场人物", "本镜角色", "画面", "画面描述", "音效", "表演", "场景", "时间", "地点", "动作", "备注", "镜头", "时长", "景别", "运镜", "提示词", "片长", "分集总览", "角色锚点", "人物设定", "全局设定"}
NO_SPEECH = re.compile(r"^[（(【\[]?(?:无台词|无对白|无|空|静默|空镜|仅音效)[）)】\]]?[。.]?$")


def number(value):
    if value.isdecimal():
        return int(value)
    digits = dict(zip("零〇一二三四五六七八九", (0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9)))
    result, current = 0, 0
    for char in value:
        if char in digits:
            current = digits[char]
        elif char in "十百千":
            result += (current or 1) * {"十": 10, "百": 100, "千": 1000}[char]
            current = 0
    return result + current


def clean_line(line):
    return re.sub(r"^\s*#{1,6}\s*", "", line).strip().strip("\ufeff")


def valid_name(name):
    return bool(re.fullmatch(r"[\w\u4e00-\u9fff·]{1,20}", name)) and not any(name == word or name.startswith(word + "规则") for word in META) and not name.startswith(("台词规则", "音效", "统一"))


def dialogue(value):
    result = []
    for line in value.splitlines():
        line = re.sub(r"^[（(【\[][^）)】\]]{0,24}[）)】\]]\s*", "", line.strip())
        if NO_SPEECH.fullmatch(line) or not line:
            continue
        match = SPOKEN.match(line)
        if match:
            name = re.sub(r"[（(【\[].*?[）)】\]]", "", match[1]).strip()
            speech = re.sub(r"^[（(【\[][^）)】\]]{0,24}[）)】\]]\s*", "", match[2]).strip()
            if valid_name(name) and not NO_SPEECH.fullmatch(speech):
                result.append((name, speech))
    return result


def parse_screenplay(script):
    lines = [clean_line(line) for line in script.splitlines()]
    explicit = any(SHOT.match(line) for line in lines)
    assets, shots, cast, scenes, episodes = [], [], {}, {}, []
    episode, scene, section, current, field_name = "", "场景 1", "", None, ""
    style, aspect, negative = "", "16:9", ""

    def character(name, description=""):
        if not valid_name(name):
            return ""
        if name not in cast:
            cast[name] = {"id": uuid4().hex, "kind": "character", "name": name, "description": description,
                          "prompt": "", "views": {}, "voice": 45 + (len(cast) % 8)}
            assets.append(cast[name])
        elif description:
            cast[name]["description"] = description[:4000]
        return cast[name]["id"]

    def scene_asset(name):
        if name not in scenes:
            scenes[name] = {"id": uuid4().hex, "kind": "scene", "name": name[:120], "description": name, "prompt": "", "views": {}}
            assets.append(scenes[name])
        return scenes[name]["id"]

    def flush():
        nonlocal current, field_name
        if current is None:
            return
        description = current.get("description", "").strip()
        speech = dialogue(current.get("dialogue", ""))
        raw_lines = [line for line in current.get('dialogue', '').splitlines() if dialogue(line)]
        voiceover = [index for index, line in enumerate(raw_lines) if re.search(r'^[^：:]{1,24}[：:]\s*[【（(][^】）)]*(?:心中|内心|心声|画外)[^】）)]*[】）)]', line)]
        if not description and speech:
            description = "、".join(dict.fromkeys(name for name, _ in speech)) + "在" + scene + "交谈。"
        if description:
            names = current.pop("cast", [])
            for name, _ in speech:
                character(name)
                if name not in names:
                    names.append(name)
            mentioned = [name for name in cast if name in description]
            names = list(dict.fromkeys(names + mentioned))
            reference = next((cast[name]["id"] for name in names if name in cast and name not in ("旁白", "画外音", "系统")), scene_asset(current.get("scene", scene)))
            seconds = current.get("duration_seconds")
            if seconds is None:
                seconds = min(10.0, max(3.0, sum(len(t) for _, t in speech) / 4.5 + 0.8)) if speech else 4.0
            seconds = round(max(0.2, float(seconds)), 3)
            frames = max(5, 4 * math.ceil((seconds * 24 - 1) / 4) + 1)
            current.update(id=uuid4().hex, episode=episode or "未分集", scene=current.get("scene", scene), description=description[:4000],
                           dialogue="\n".join(name + "：" + words for name, words in speech)[:4000],
                           title=current.get("title") or f"镜头 {len(shots) + 1:02d}", framing=current.get("framing", "中景" if speech else "全景"),
                           camera=current.get("camera", "固定镜头" if speech else "缓慢推进"), duration_seconds=seconds,
                           frames=frames, fps=24, duration_mode='script', voiceover_lines=voiceover, video_model="5b", reference_asset=reference, characters=names,
                           prompt=(current.get("prompt") or description + ("，表演：" + current["performance"] if current.get("performance") else "") + "，电影感构图，动作自然连贯。")[:2000])
            shots.append(current)
        current, field_name = None, ""

    for line in lines:
        if not line or re.fullmatch(r"[=\-—_─━*·\s]{3,}", line):
            continue
        if line.startswith(("《", "共 ", "共计", "合计", "【下集预告", "【本集预告")):
            continue
        if line in ("【分集总览】", "分集总览"):
            flush(); section = "overview"; continue
        if line in ("【全局设定】", "全局设定"):
            flush(); section = "global"; continue
        if line in ("【角色锚点】", "【人物设定】", "【角色设定】", "角色锚点", "人物设定", "角色设定"):
            flush(); section = "cast"; continue
        if line in ("【剧本】", "【正文】", "剧本正文"):
            section = ""; continue
        # Overview lines describe episodes but are never episode bodies.
        if section == "overview":
            if EPISODE.match(line) and not re.search(r'[｜|]', line):
                section = ""
            else:
                continue
        ep = EPISODE.match(line)
        if ep:
            flush(); section = ""; episode = f"第{number(ep[1])}集" + (" " + ep[2] if ep[2] else "")
            episodes.append(episode)
            location = re.sub(r"^《[^》]+》\s*", "", ep[2])
            location = re.split(r"\s*片长|\s*[｜|]", location)[0].strip()
            scene = location if location and "《" in ep[2] else "场景 " + str(len(episodes))
            continue
        if section == "global":
            label, sep, value = line.partition("：")
            if not sep:
                label, sep, value = line.partition(":")
            if label in ("统一画风", "整体风格"):
                style = value.strip()[:200]
            elif label == "画幅":
                aspect = "9:16" if re.search(r"9\s*[:：]\s*16|竖屏", value) else "1:1" if "1:1" in value else "16:9"
            elif label in ("负面词", "负面提示词"):
                negative = value.strip()[:2000]
            continue
        if section == "cast":
            match = re.match(r"^([^｜:：]{1,20})[｜:：]\s*(.+)$", line)
            if match:
                character(match[1].strip(), match[2].strip())
            continue
        if SCENE.match(line):
            flush(); scene = re.sub(r"^【场景】\s*", "", line)[:120]; continue
        if line.startswith(("出场人物：", "出场人物:", "人物：", "人物:")):
            for name in re.split(r"[、，,\s]+", re.split(r"[：:]", line, maxsplit=1)[-1]):
                character(name)
            continue
        head = SHOT.match(line)
        if head:
            flush()
            current = {"title": "镜" + (head[1] or head[2]).replace(" ", ""), "description": "", "dialogue": "", "scene": scene}
            parts = [item.strip() for item in re.split(r"[｜|]", head[3])]
            for part in parts:
                length = re.fullmatch(r"([\d.]+)\s*(?:s|秒)", part, re.I)
                if length:
                    current["duration_seconds"] = float(length[1])
                elif re.search(r"本镜角色|角色|人物", part):
                    current["cast"] = [name.strip() for name in re.split(r"[、,，]", re.split(r"[：:]", part, maxsplit=1)[-1]) if name.strip() not in ("空镜", "无", "无人")]
                elif part and ("景" in part or part.startswith("特写")):
                    view = re.split(r"[·•/／]", part, maxsplit=1)
                    current["framing"] = view[0]; current["camera"] = view[1] if len(view) > 1 else "固定镜头"
            continue
        if explicit:
            if current is None:
                continue
            match = FIELD.match(line)
            if match:
                label, value = match.groups()
                field_name = {"画面": "description", "画面描述": "description", "画面提示词": "description", "台词": "dialogue", "对白": "dialogue", "字幕": "dialogue", "音效": "sound_effects", "表演": "performance", "景别": "framing", "运镜": "camera", "场景": "scene", "视频提示词": "prompt", "提示词": "prompt"}.get(label, "")
                if label == "时长":
                    length = re.search(r"[\d.]+", value)
                    if length:
                        current["duration_seconds"] = float(length[0])
                elif field_name:
                    current[field_name] = (current.get(field_name, "") + "\n" + value).strip()
            elif field_name:
                current[field_name] = (current.get(field_name, "") + "\n" + line).strip()
            continue
        spoken = dialogue(line)
        if spoken:
            if current is None:
                current = {"description": "", "dialogue": "", "scene": scene}
            current["dialogue"] = (current["dialogue"] + "\n" + line).strip()
            # Keep conversational beats short without losing subsequent episodes.
            if len(dialogue(current["dialogue"])) >= 2:
                flush()
        else:
            if re.match(r"^(?:【[^】]+】|[^：:]{1,20}[：:])", line) and not line.startswith(("（", "(")):
                continue
            flush()
            current = {"description": line.strip("（）()"), "dialogue": "", "scene": scene}
    flush()
    episode_list = list(dict.fromkeys(shot["episode"] for shot in shots))
    return {"assets": assets, "shots": shots, "episodes": [{"title": name, "shots": sum(s["episode"] == name for s in shots), "duration_seconds": round(sum(s["duration_seconds"] for s in shots if s["episode"] == name), 3)} for name in episode_list],
            "style": style, "aspect_ratio": aspect, "negative_prompt": negative, "method": "rules",
            "note": "已识别分集、人物锚点、画面、台词与原始时长；分隔线和制作规则不生成镜头。"}
