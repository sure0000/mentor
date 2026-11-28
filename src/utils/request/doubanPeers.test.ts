// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  parseDoubanComments,
  parseDoubanQuotes,
  parseDoubanReviews,
  parseReviewFull,
} from "./doubanPeers";

// 取自豆瓣《思考，快与慢》公开页面（2026-11-28），已去除用户名与头像
const COMMENTS = `<div class="comment-list"><ul><li class="comment-item" data-cid="580985357">
      <div class="avatar">
        <a  href="https://www.douban.com/people/u/">
          <img src="">
        </a>
      </div>
    <div class="comment">
      <h3>
        <span class="comment-vote">
            <span id="c-580985357" class="vote-count">1168</span>
              <a id="btn-580985357" href="" class="j a_show_login" data-cid="580985357">有用</a>

        </span>
        <span class="comment-info">
            <a href="https://www.douban.com/people/u/">u</a>
            <span class="user-stars allstar50 rating" title="力荐"></span>
            <a class="comment-time" href="/comment/580985357/?_spm_id=NDE0MDY2NDI">2014-06-12 19:17:55</a>
          <span class="comment-location"></span>
        </span>
      </h3>
      <p class="comment-content">
      
        <span class="short">这本书买了一年多断断续续的看，又掺着看了黑天鹅、社会心理学和经济学，最终看完的时候夹了一大摞即时贴…有空的时候还应该再翻一下。判断某人是否理智的唯一标准是看他是否知行合一而不是他的信念和偏好是否合理。</span>
      </p>
    </div>
  </li><li class="comment-item" data-cid="810354971">
      <div class="avatar">
        <a  href="https://www.douban.com/people/u/">
          <img src="">
        </a>
      </div>
    <div class="comment">
      <h3>
        <span class="comment-vote">
            <span id="c-810354971" class="vote-count">878</span>
              <a id="btn-810354971" href="" class="j a_show_login" data-cid="810354971">有用</a>

        </span>
        <span class="comment-info">
            <a href="https://www.douban.com/people/u/">u</a>
            <span class="user-stars allstar10 rating" title="很差"></span>
            <a class="comment-time" href="/comment/810354971/?_spm_id=MTAwMTQ0OA">2014-05-26 09:36:18</a>
          <span class="comment-location"></span>
        </span>
      </h3>
      <p class="comment-content">
      
        <span class="short">看似高大上，开篇以为是讲脑科学的，后来发现就是一个学术版的怪诞心理学，这类书已经很多了，此书写的太罗嗦，而且小样本实验本身的可靠性就值得怀疑。副标题可以是：你看这些愚蠢的人类，可是我也没有答案。</span>
      </p>
    </div>
  </li></ul></div>`;

const REVIEWS = `<div class="review-list"><div data-cid="5978072">
        <div class="main review-item" id="5978072">

            
    
    <header class="main-hd">
        <a href="https://www.douban.com/people/u/" class="avator">
            <img width="24" height="24" src="">
        </a>

        <a href="https://www.douban.com/people/u/" class="name">u</a>
            <span class="allstar50 main-title-rating" title="力荐"></span>

        <span content="2013-05-20" class="main-meta">2013-05-20 23:52:55</span>



    </header>


            <div class="main-bd">

                <h2><a href="https://book.douban.com/review/5978072/">好奇的理性</a></h2>

                <div id="review_5978072_short" class="review-short" data-rid="5978072">
                    <div class="short-content">

                            一般来说，我会尽量避免“最佳图书”之类的表达，此之蜜糖、彼之毒药，从个人好恶出发的评价往往缺乏参考价值。不过，我很想说 《思考，快与慢》是我见过的最有用的书。原因有三：首先，这是本讲述知识和方法的工具书，有用与否相对客观，可以评价；其次，这本书的主题“如何思...

                        &nbsp;(<a href="javascript:;" id="toggle-5978072-copy" class="unfold" title="展开">展开</a>)
                    </div>
                </div>

                <div id="review_5978072_full" class="hidden">
                    <div id="review_5978072_full_content" class="full-content"></div>
                </div>

                <div class="action">
                    <a href="javascript:;" class="action-btn up" data-rid="5978072" title="有用">
                            1225
                    </a>
                    <a href="javascript:;" class="action-btn down" data-rid="5978072" title="没用">
                            34
                    </a>
                    <a href="https://book.douban.com/review/5978072/#comments" class="reply ">74回应</a>

                    <a href="javascript:;;" class="fold hidden" data-rid="5978072">收起</a>
                </div>
            </div>
        </div>
    </div><div data-cid="5718966">
        <div class="main review-item" id="5718966">

            
    
    <header class="main-hd">
        <a href="https://www.douban.com/people/u/" class="avator">
            <img width="24" height="24" src="">
        </a>

        <a href="https://www.douban.com/people/u/" class="name">u</a>
            <span class="allstar50 main-title-rating" title="力荐"></span>

        <span content="2012-12-29" class="main-meta">2012-12-29 17:24:09</span>



    </header>


            <div class="main-bd">

                <h2><a href="https://book.douban.com/review/5718966/">【蜡翼·笔记】代价最小，效果最好</a></h2>

                <div id="review_5718966_short" class="review-short" data-rid="5718966">
                    <div class="short-content">

                            快慢： 快思考包括直觉思维的不同形式，例如专家式和启发式，也包括感觉和记忆等所有无意识的大脑活动。而慢思考是一种更慢、更严谨，需要投入更多脑力的思考形式。前者的直觉性往往比当事人感觉到的还要大，而且它也是做出的决策和判断的幕后主使。虽然快思考是我们许多错误的...

                        &nbsp;(<a href="javascript:;" id="toggle-5718966-copy" class="unfold" title="展开">展开</a>)
                    </div>
                </div>

                <div id="review_5718966_full" class="hidden">
                    <div id="review_5718966_full_content" class="full-content"></div>
                </div>

                <div class="action">
                    <a href="javascript:;" class="action-btn up" data-rid="5718966" title="有用">
                            247
                    </a>
                    <a href="javascript:;" class="action-btn down" data-rid="5718966" title="没用">
                            12
                    </a>
                    <a href="https://book.douban.com/review/5718966/#comments" class="reply ">14回应</a>

                    <a href="javascript:;;" class="fold hidden" data-rid="5718966">收起</a>
                </div>
            </div>
        </div>
    </div></div>`;

describe("parseDoubanComments", () => {
  it("reads text, stars and votes", () => {
    const list = parseDoubanComments(COMMENTS);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ id: "580985357", stars: 5, votes: 1168 });
    expect(list[0].text.startsWith("这本书买了一年多")).toBe(true);
    expect(list[1]).toMatchObject({ stars: 1, votes: 878 });
  });

  it("returns nothing for unrelated pages", () => {
    expect(parseDoubanComments("<title>没有访问权限</title>")).toEqual([]);
  });
});

describe("parseDoubanReviews", () => {
  it("reads id, title, summary without the unfold link, stars and votes", () => {
    const list = parseDoubanReviews(REVIEWS);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({
      id: "5978072",
      title: "好奇的理性",
      stars: 5,
      votes: 1225,
    });
    expect(list[0].text.startsWith("一般来说")).toBe(true);
    expect(list[0].text).not.toContain("展开");
  });
});

describe("parseReviewFull", () => {
  it("extracts review text from the JSON body", () => {
    const body =
      '<div class="main-bd"><div class="review-content clearfix">第一段<p>第二段</p><script>x()</script></div></div>';
    expect(parseReviewFull({ body, votes: {} })).toBe("第一段第二段");
  });

  it("tolerates bad input", () => {
    expect(parseReviewFull(null)).toBe("");
    expect(parseReviewFull({ body: 1 })).toBe("");
  });
});

const QUOTES = `<div class="blockquote-list"><ul><li>
          <figure>
            斯洛维克想摆脱专家对风险判断的绝对控制，因此他对专家的理论依据——风险是客观的——发起了挑战。
“风险界定是一种权力运作。” (<a href="https://book.douban.com/annotation/19841124/">查看原文</a>)

            <div class="blockquote-extra">
              <div class='blockquote-meta'>
                <a href="https://www.douban.com/people/u/" class="author-avatar">
                  <img width="20" height="20" src="">
                </a>
                <a class="author-name" href="https://www.douban.com/people/u/">u</a>
                  <span>54赞</span>
                <datetime>2012-07-22 18:18:16</datetime>
              </div>

              
              <figcaption title="引自章节：第13章 焦虑情绪与风险政策的设计">
                —— 引自章节：第13章 焦虑情绪与风险政策的设计
              </figcaption>
            </div>
          </figure>
        </li><li>
          <figure>
            简单说来，如果你听从自己的直觉，就常常会因为把随机事件看做是有规律的事件而犯错。我们都非常愿意相信生活中大多数事情并不是随机的。 (<a href="https://book.douban.com/annotation/19840948/">查看原文</a>)

            <div class="blockquote-extra">
              <div class='blockquote-meta'>
                <a href="https://www.douban.com/people/u/" class="author-avatar">
                  <img width="20" height="20" src="">
                </a>
                <a class="author-name" href="https://www.douban.com/people/u/">u</a>
                  <span>1回复</span>
                  <span>16赞</span>
                <datetime>2012-07-22 18:07:40</datetime>
              </div>

              
              <figcaption title="引自第99页">
                —— 引自第99页
              </figcaption>
            </div>
          </figure>
        </li><li>
          <figure>
            当今世界，将效用层叠发挥到极致的人最有可能是那些恐怖分子。除了几次可怕的事件，比如911事件，恐怖袭击导致的死亡人数与其他死亡原因相比是非常小的。即使在恐怖活动猖獗的国家，比如以色列，每周的死亡人数也远不及交通事故死亡的人数多。

概率忽视和效用层叠的不同在于两种发现的可得性和呈现到脑中的轻松度和概率。媒体不断重复的可怕画面可使每个人处于崩溃的边缘。我们都有这样的体验，想劝自己冷静下来是非常难的。恐怖主义是直接和系统1对话的。 (<a href="https://book.douban.com/annotation/27389384/">查看原文</a>)

            <div class="blockquote-extra">
              <div class='blockquote-meta'>
                <a href="https://www.douban.com/people/u/" class="author-avatar">
                  <img width="20" height="20" src="">
                </a>
                <a class="author-name" href="https://www.douban.com/people/u/">u</a>
                  <span>4回复</span>
                  <span>19赞</span>
                <datetime>2013-07-02 15:45:22</datetime>
              </div>

              
              <figcaption title="引自章节：看完这段话我就支持斯诺登了！">
                —— 引自章节：看完这段话我就支持斯诺登了！
              </figcaption>
            </div>
          </figure>
        </li></ul></div>`;

describe("parseDoubanQuotes", () => {
  it("reads text with line breaks, likes and chapter hints", () => {
    const list = parseDoubanQuotes(QUOTES);
    expect(list).toHaveLength(3);
    expect(list[0].text.split("\n")).toEqual([
      "斯洛维克想摆脱专家对风险判断的绝对控制，因此他对专家的理论依据——风险是客观的——发起了挑战。",
      "“风险界定是一种权力运作。”",
    ]);
    expect(list[0]).toMatchObject({
      likes: 54,
      chapterHint: "引自章节：第13章 焦虑情绪与风险政策的设计",
    });
    expect(list[0].text).not.toContain("查看原文");
    expect(list[1]).toMatchObject({ likes: 16, chapterHint: "引自第99页" });
    // 「4回复 19赞」：取赞数，不取回复数
    expect(list[2].likes).toBe(19);
  });
});
