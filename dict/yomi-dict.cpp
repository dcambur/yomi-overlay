// The app's dictionary helper, on hoshidicts.
//
//   yomi-dict import <zip> <folder>   one dictionary into <folder>/<title>, a JSON line out
//   yomi-dict serve                   NDJSON requests on stdin, one reply line each
//
// Requests: open {dicts:[{path,kind}]}, lookup {text,max,scan}, kanji {text},
// kanji_in {chars}. Every reply carries the request's id.

#include <glaze/glaze.hpp>

#include <cstdio>
#include <iostream>
#include <map>
#include <string>
#include <vector>

#include "hoshidicts/deinflector.hpp"
#include "hoshidicts/importer.hpp"
#include "hoshidicts/lookup.hpp"
#include "hoshidicts/query.hpp"

// Named, not anonymous: glaze reflects only types with linkage.
namespace yomi_dict {

struct ImportReply {
  bool ok = false;
  std::string title;
  std::string error;
  size_t terms = 0;
  size_t freq = 0;
  size_t pitch = 0;
  size_t kanji = 0;
};

struct DictionaryPath {
  std::string path;
  std::string kind;  // term, freq, pitch or kanji
};

struct Request {
  int id = 0;
  std::string op;
  std::vector<DictionaryPath> dicts;
  std::string text;
  int max = 32;
  int scan = 12;
  std::vector<std::string> chars;
};

struct Glossary {
  std::string dict;
  glz::raw_json glossary;
  std::string tags;
};

struct FrequencyValue {
  std::string dict;
  int value = 0;
  std::string display;
};

struct PitchValue {
  std::string dict;
  int position = 0;
};

struct Result {
  std::string matched;
  std::string deinflected;
  std::vector<std::string> trace;
  std::string expression;
  std::string reading;
  int score = 0;
  int preprocessed = 0;
  std::vector<Glossary> glossaries;
  std::vector<FrequencyValue> freq;
  std::vector<PitchValue> pitch;
};

struct LookupReply {
  int id = 0;
  std::vector<Result> results;
};

struct Kanji {
  std::string dict;
  std::string onyomi;
  std::string kunyomi;
  std::string tags;
  std::vector<std::string> meanings;
  std::map<std::string, std::string> stats;
};

struct KanjiReply {
  int id = 0;
  std::vector<Kanji> entries;
};

struct KanjiInReply {
  int id = 0;
  std::vector<std::string> chars;
};

struct StatusReply {
  int id = 0;
  bool ok = true;
  std::string error;
};

}  // namespace yomi_dict

namespace {

using namespace yomi_dict;
constexpr auto LENIENT = glz::opts{.error_on_unknown_keys = false};

template <class Reply>
void send(const Reply& reply) {
  std::string line;
  if (glz::write_json(reply, line)) line = R"({"error":"could not write the reply"})";
  std::fwrite(line.data(), 1, line.size(), stdout);
  std::fputc('\n', stdout);
  std::fflush(stdout);
}

int run_import(const std::string& zip, const std::string& folder) {
  ImportResult imported = dictionary_importer::import(zip, folder);
  auto& meta = imported.summary.counts.termMeta;
  send(ImportReply{.ok = imported.success,
                   .title = imported.title,
                   .error = imported.error,
                   .terms = imported.summary.counts.terms.total,
                   .freq = meta["freq"],
                   .pitch = meta["pitch"] + meta["ipa"],
                   .kanji = imported.summary.counts.kanji.total});
  return imported.success ? 0 : 1;
}

Result to_result(const LookupResult& found) {
  Result result{.matched = found.matched,
                .deinflected = found.deinflected,
                .expression = found.term.expression,
                .reading = found.term.reading,
                .score = found.term.score,
                .preprocessed = found.preprocessor_steps};
  for (const auto& step : found.trace) result.trace.push_back(step.name);

  for (const auto& entry : found.term.glossaries) {
    result.glossaries.push_back({.dict = entry.dict_name,
                                 .glossary = glz::raw_json{entry.glossary},
                                 .tags = entry.definition_tags});
  }
  for (const auto& entry : found.term.frequencies) {
    for (const auto& frequency : entry.frequencies) {
      result.freq.push_back({entry.dict_name, frequency.value, frequency.display_value});
    }
  }
  for (const auto& entry : found.term.pitches) {
    for (const auto& pitch : entry.pitches) result.pitch.push_back({entry.dict_name, pitch.position});
  }
  return result;
}

// Opening swaps in a new set whole, so a reorder or a removed dictionary needs no restart.
int serve() {
  Deinflector deinflector;
  auto query = std::make_unique<DictionaryQuery>();
  std::string line;
  while (std::getline(std::cin, line)) {
    Request request;
    if (glz::read<LENIENT>(request, line)) {
      send(StatusReply{.ok = false, .error = "not a request"});
      continue;
    }
    try {
      if (request.op == "open") {
        auto fresh = std::make_unique<DictionaryQuery>();
        for (const auto& dict : request.dicts) {
          if (dict.kind == "term") fresh->add_term_dict(dict.path);
          else if (dict.kind == "freq") fresh->add_freq_dict(dict.path);
          else if (dict.kind == "pitch") fresh->add_pitch_dict(dict.path);
          else if (dict.kind == "kanji") fresh->add_kanji_dict(dict.path);
        }
        query = std::move(fresh);
        send(StatusReply{.id = request.id});
      } else if (request.op == "lookup") {
        Lookup lookup(*query, deinflector);
        LookupReply reply{.id = request.id};
        for (const auto& found : lookup.lookup(request.text, request.max, request.scan)) {
          reply.results.push_back(to_result(found));
        }
        send(reply);
      } else if (request.op == "kanji") {
        KanjiReply reply{.id = request.id};
        for (auto& entry : query->query_kanji(request.text).entries) {
          reply.entries.push_back({.dict = entry.dict_name,
                                   .onyomi = entry.onyomi,
                                   .kunyomi = entry.kunyomi,
                                   .tags = entry.tags,
                                   .meanings = std::move(entry.definitions),
                                   .stats = {entry.stats.begin(), entry.stats.end()}});
        }
        send(reply);
      } else if (request.op == "kanji_in") {
        KanjiInReply reply{.id = request.id};
        for (const auto& character : request.chars) {
          if (!query->query_kanji(character).entries.empty()) reply.chars.push_back(character);
        }
        send(reply);
      } else {
        send(StatusReply{.id = request.id, .ok = false, .error = "unknown op: " + request.op});
      }
    } catch (const std::exception& failure) {
      send(StatusReply{.id = request.id, .ok = false, .error = failure.what()});
    }
  }
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  std::vector<std::string> args(argv + 1, argv + argc);
  if (args.size() == 3 && args[0] == "import") return run_import(args[1], args[2]);
  if (args.size() == 1 && args[0] == "serve") return serve();
  std::fprintf(stderr, "usage: yomi-dict import <zip> <folder> | yomi-dict serve\n");
  return 2;
}
