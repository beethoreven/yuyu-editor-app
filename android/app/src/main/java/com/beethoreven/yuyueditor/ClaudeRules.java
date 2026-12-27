package com.beethoreven.yuyueditor;

import java.io.IOException;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** 校對的請求。介面只能給模型和內容，其他的都照清單上寫的，改不了。 */
record ClaudeRules(Set<String> models, Set<String> plain, int maxContent, Map<String, ?> request, Object fallbacks, String betas) {

    static ClaudeRules parse(String text) throws JSONException {
        JSONObject all = new JSONObject(text);
        Set<String> models = new HashSet<>();
        Set<String> plain = new HashSet<>();
        JSONArray list = all.getJSONArray("models");
        for (int i = 0; i < list.length(); i++) {
            JSONObject model = list.getJSONObject(i);
            models.add(model.getString("id"));
            if (model.optBoolean("plain")) plain.add(model.getString("id"));
        }
        JSONObject fixed = all.getJSONObject("request");
        Map<String, Object> request = new HashMap<>();
        for (var names = fixed.keys(); names.hasNext(); ) {
            String name = names.next();
            request.put(name, fixed.get(name));
        }
        JSONObject fallback = all.getJSONObject("fallback");
        return new ClaudeRules(models, plain, all.getInt("maxContent"), request, fallback.get("fallbacks"), fallback.getJSONArray("betas").join(",").replace("\"", ""));
    }

    Map<String, Object> body(String model, String content) throws IOException {
        if (model == null || !models.contains(model)) throw new IOException("找不到選擇的 Claude 模型，請在設定換一個");
        if (content == null || content.isEmpty()) throw new IOException("沒有要校對的內容");
        if (content.length() > maxContent) throw new IOException("要校對的內容太長了");
        Map<String, Object> body = new HashMap<>(request);
        body.put("model", model);
        body.put("messages", List.of(Map.of("role", "user", "content", content)));
        // 有的模型沒有伺服器端的替補機制。
        if (!plain.contains(model)) body.put("fallbacks", fallbacks);
        return body;
    }

    String betasFor(String model) {
        return plain.contains(model) ? "" : betas;
    }
}
